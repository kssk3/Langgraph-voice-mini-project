# 3단계. 실제 모델 연결

> 완료 기준: Zod 검증을 통과한 Luna 응답과, 실제 WAV에서 추출한 수신자·용건·마감 기한을 각각 확인한다.

로드맵 순서대로 **① 텍스트 전사문 → Luna 구조화 응답**을 먼저 확인하고, **② 실제 WAV 전사**를 따로 확인한 뒤, 3단계 끝에서 둘을 그래프에 꽂는다. 그래프와 노드 코드는 바꾸지 않는다. 포트의 구현만 바뀐다.

> ⚠️ 이 단계의 스크립트는 **실제 API를 호출한다**. `try-extract.ts`는 `OPENAI_API_KEY`로 Luna를 부르며 비용이 든다. `try-transcribe.ts`는 `GOOGLE_API_KEY`로 Gemini를 부르며 무료 등급으로 쓸 수 있다. 참고 코드는 오프라인으로 요청 형식만 확인했고 실제 호출은 하지 않았다.

> 🎙️ **음성 전사는 Gemini `gemini-3.5-flash-lite`, 텍스트 작업은 OpenAI Luna가 맡는다.** 전사 스크립트(②)는 `GOOGLE_API_KEY`만 있으면 무료 등급으로 돌릴 수 있다.

## 준비: Gemini 패키지와 키

[Google AI Studio](https://aistudio.google.com/apikey)에서 API 키를 발급해 `backend/.env`의 `GOOGLE_API_KEY=`에 넣는다. 그다음 프로젝트 루트에서 LangChain의 Gemini 연동 패키지를 설치한다. 참고 코드는 `2.3.6`으로 검증했다.

```bash
npm install @langchain/google-genai@2.3.6 -w backend
```

## 파일 (타이핑 순서)

### 1. `backend/src/application/errors.ts` — 기존 파일에 추가

SDK마다 다른 예외를 애플리케이션 오류 하나로 모은다. 5단계에서 HTTP 502가 된다.

```ts
export class ModelUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ModelUnavailableError";
  }
}
```

### 2. `backend/src/infrastructure/call-model.ts` — 새 파일

모델 호출을 감싸는 작은 헬퍼. 도메인 오류는 그대로 두고 나머지만 `ModelUnavailableError`로 바꾼다. OpenAI와 Gemini가 함께 쓰므로 공급자 폴더가 아니라 `infrastructure/` 바로 아래에 둔다.

```ts
import { ModelUnavailableError } from "../application/errors.js";
import { DomainError } from "../domain/domain-error.js";

// OpenAI·Gemini SDK 예외를 애플리케이션이 아는 오류로 바꿔 HTTP 502로 이어지게 한다.
export async function callModel<T>(label: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new ModelUnavailableError(`${label} 호출 실패`, { cause: error });
  }
}
```

### 3. `backend/src/infrastructure/openai/schemas.ts` — 새 파일

OpenAI Structured Outputs는 **모든 필드가 required**여야 한다. 그래서 '모를 수 있는 값'은 `.optional()`이 아니라 `.nullable()`로 둔다. `.describe()` 문구는 JSON Schema 설명으로 모델에 전달된다.

```ts
import { z } from "zod";

// Structured Outputs는 모든 필드를 required로 요구한다. 모르는 값은 optional이 아니라 null로 받는다.
export const ExtractionSchema = z.object({
  recipient_name: z.string().nullable().describe("메일을 받을 사람 이름. 없으면 null"),
  mentioned_email: z.string().nullable().describe("음성에서 직접 말한 이메일 주소. 없으면 null"),
  email_change_requested: z
    .boolean()
    .describe("기존 연락처 주소를 바꿔 달라는 명시적 요청이 있었는가"),
  purpose: z.string().nullable().describe("용건 한 문장"),
  deadline: z.string().nullable().describe("원문에 나온 마감 기한 문구 그대로. 없으면 null"),
  subject: z.string().describe("비즈니스 메일 제목"),
  body: z.string().describe("공손한 한국어 비즈니스 메일 본문"),
});

export const ReviewSchema = z.object({
  score: z.number().int().min(1).max(5).describe("1~5 정수"),
  feedback: z.string().describe("점수의 근거와 고칠 점"),
});

export const RevisionSchema = z.object({
  subject: z.string(),
  body: z.string(),
});
```

### 4. `backend/src/infrastructure/openai/openai-mail-writer.ts` — 새 파일

`initChatModel(이름, { modelProvider: "openai", useResponsesApi: true })`가 Luna를 Responses API로 부른다. `withStructuredOutput(Zod)`는 응답을 Zod로 파싱하므로 **모델 출력도 런타임에 검증**된다. 오프라인에서 요청 본문을 가로채 보면 `/v1/responses`로 `json_schema` 형식이 전송된다.

```ts
import { initChatModel } from "langchain";
import type { ExtractionResult, MailWriter } from "../../application/ports.js";
import { DraftReview } from "../../domain/draft-review.js";
import { EmailDraft } from "../../domain/email-draft.js";
import { callModel } from "../call-model.js";
import { ExtractionSchema, ReviewSchema, RevisionSchema } from "./schemas.js";

const EXTRACT_PROMPT = `너는 음성 메모를 비즈니스 메일로 바꾸는 비서다.
전사문에 있는 사실만 사용한다. 이름·이메일·기한을 지어내지 말고 없으면 null로 둔다.`;

const CRITIQUE_PROMPT = `너는 비즈니스 메일 검수자다. 공손한 어조, 요청의 명확성, 마감 기한 포함 여부를 1~5점 정수로 채점한다.
초안의 기한이 전사문과 다르거나 빠졌으면 3점 이하로 준다.`;

const REFINE_PROMPT = `피드백을 반영해 제목과 본문을 고친다. 수신자와 전사문의 기한 문구는 바꾸지 않는다.`;

export class OpenAiMailWriter implements MailWriter {
  private constructor(private readonly model: Awaited<ReturnType<typeof initChatModel>>) {}

  static async create(modelName: string): Promise<OpenAiMailWriter> {
    const model = await initChatModel(modelName, {
      modelProvider: "openai",
      useResponsesApi: true,
      temperature: 0,
    });
    return new OpenAiMailWriter(model);
  }

  async extract(transcript: string): Promise<ExtractionResult> {
    // 모델 응답도 외부 입력이다. withStructuredOutput이 Zod로 파싱해 형식이 다르면 예외를 던진다.
    const out = await callModel("엔티티 추출", () =>
      this.model.withStructuredOutput(ExtractionSchema, { name: "voice_mail_extraction" }).invoke([
        { role: "system", content: EXTRACT_PROMPT },
        { role: "user", content: `전사문:\n${transcript}` },
      ]),
    );
    return {
      facts: {
        recipientName: out.recipient_name,
        mentionedEmail: out.mentioned_email,
        emailChangeRequested: out.email_change_requested,
        purpose: out.purpose,
        deadline: out.deadline,
      },
      draft: EmailDraft.create(out.subject, out.body, out.deadline),
    };
  }

  async critique(transcript: string, draft: EmailDraft): Promise<DraftReview> {
    const out = await callModel("초안 검수", () =>
      this.model.withStructuredOutput(ReviewSchema, { name: "draft_review" }).invoke([
        { role: "system", content: CRITIQUE_PROMPT },
        {
          role: "user",
          content: `전사문:\n${transcript}\n\n기한: ${draft.deadline ?? "없음"}\n제목: ${draft.subject}\n본문:\n${draft.body}`,
        },
      ]),
    );
    return DraftReview.create(out.score, out.feedback);
  }

  async refine(transcript: string, draft: EmailDraft, review: DraftReview): Promise<EmailDraft> {
    const out = await callModel("초안 보완", () =>
      this.model.withStructuredOutput(RevisionSchema, { name: "draft_revision" }).invoke([
        { role: "system", content: REFINE_PROMPT },
        {
          role: "user",
          content: `전사문:\n${transcript}\n\n피드백(${review.score}점): ${review.feedback}\n\n제목: ${draft.subject}\n본문:\n${draft.body}`,
        },
      ]),
    );
    return draft.revise(out.subject, out.body);
  }
}
```

### 5. `backend/src/infrastructure/gemini/gemini-transcriber.ts` — 새 파일

**음성 전사 = Gemini `gemini-3.5-flash-lite`.** `Transcriber` 포트를 구현하므로 그래프·노드·테스트는 그대로다. 오디오는 OpenAI 때와 똑같이 **표준 `contentBlocks`**의 `{ type: "audio" }`로 만든다. 요청을 가로채 확인하면 LangChain이 이를 Gemini 형식 `{ inlineData: { mimeType: "audio/wav", data } }`로 바꿔 `models/gemini-3.5-flash-lite:generateContent`로 보낸다. 공급자마다 다른 형식은 어댑터가 흡수한다는 것이 포트·어댑터 구조의 핵심이다. 인라인 전송은 요청 전체가 20 MB 미만이어야 하며, 5단계의 5 MiB 한도 안에 들어간다.

```ts
import { HumanMessage } from "@langchain/core/messages";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import type { AudioInput, Transcriber } from "../../application/ports.js";
import { callModel } from "../call-model.js";

// Gemini 공식 문서의 MIME 타입. MP3는 audio/mp3로 보낸다.
const MIME_TYPE = { wav: "audio/wav", mp3: "audio/mp3" } as const;

export class GeminiTranscriber implements Transcriber {
  private readonly model: ChatGoogleGenerativeAI;

  constructor(modelName: string, apiKey: string) {
    this.model = new ChatGoogleGenerativeAI({ model: modelName, apiKey, temperature: 0 });
  }

  async transcribe(audio: AudioInput): Promise<string> {
    // OpenAI 전사기와 같은 표준 contentBlocks를 쓴다. 공급자별 형식(inlineData)은 LangChain이 바꿔 준다.
    const message = new HumanMessage({
      contentBlocks: [
        { type: "text", text: "이 한국어 음성을 들리는 그대로 전사해. 설명 없이 전사문만 출력해." },
        {
          type: "audio",
          data: Buffer.from(audio.data).toString("base64"),
          mimeType: MIME_TYPE[audio.format],
        },
      ],
    });
    const response = await callModel("음성 전사(Gemini)", () => this.model.invoke([message]));
    const text = response.text.trim();
    if (text.length === 0) throw new Error("전사 결과가 비어 있다");
    return text;
  }
}
```

### 6. `backend/src/infrastructure/openai/openai-transcriber.ts` — 새 파일

**선택(유료 대안).** 같은 포트를 OpenAI `gpt-audio-1.5`로 구현한 버전이다. `main.ts`는 쓰지 않으므로 건너뛰어도 된다. 공급자를 바꾸는 비용이 이 파일 하나라는 것을 비교해 보는 용도다.

⚠️ **실제로 확인한 함정 두 가지(OpenAI 기준).** ① 오디오 블록을 `content`에 넣으면 LangChain이 변환하지 않고 그대로 보내 OpenAI가 거부한다. `contentBlocks`에 넣어야 `input_audio`로 바뀐다. ② LangChain은 MIME 타입의 `/` 뒤를 형식으로 쓴다. MP3를 흔한 `audio/mpeg`로 주면 `wav`로 잘못 전송되므로 `audio/mp3`로 고정한다.

```ts
import { HumanMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { callModel } from "../call-model.js";
import type { AudioInput, Transcriber } from "../../application/ports.js";

// LangChain은 mimeType의 "/" 뒤를 OpenAI format으로 쓴다. "audio/mpeg"이면 wav로 잘못 보내므로 mp3로 고정한다.
const MIME_TYPE = { wav: "audio/wav", mp3: "audio/mp3" } as const;

export class OpenAiTranscriber implements Transcriber {
  private readonly model: ChatOpenAI;

  constructor(modelName: string) {
    // input_audio는 Chat Completions 경로에서 보낸다. 출력은 텍스트만 받는다.
    this.model = new ChatOpenAI({ model: modelName, modalities: ["text"], temperature: 0 });
  }

  async transcribe(audio: AudioInput): Promise<string> {
    // content가 아니라 contentBlocks에 넣어야 LangChain이 OpenAI input_audio 형식으로 변환한다.
    const message = new HumanMessage({
      contentBlocks: [
        { type: "text", text: "이 한국어 음성을 들리는 그대로 전사해. 설명 없이 전사문만 출력해." },
        {
          type: "audio",
          data: Buffer.from(audio.data).toString("base64"),
          mimeType: MIME_TYPE[audio.format],
        },
      ],
    });
    const response = await callModel("음성 전사", () => this.model.invoke([message]));
    const text = response.text.trim();
    if (text.length === 0) throw new Error("전사 결과가 비어 있다");
    return text;
  }
}
```

### 7. `backend/scripts/try-extract.ts` — 새 파일

로드맵 순서대로 **텍스트 → 구조화 응답**만 먼저 확인한다. 실패 원인을 오디오와 분리할 수 있다. **Zod 경계 ④:** `withStructuredOutput`이 모델 응답을 `schemas.ts`로 파싱하고, 어기면 `ModelUnavailableError`(→ 502)가 된다.

```ts
// 3단계 ①: 전사문 예시로 Luna 구조화 응답만 확인한다. (OPENAI_API_KEY 필요, 호출 비용 발생)
import { OpenAiMailWriter } from "../src/infrastructure/openai/openai-mail-writer.js";
import { SAMPLE_TRANSCRIPT } from "../test/fakes.js";

const writer = await OpenAiMailWriter.create(process.env.OPENAI_TEXT_MODEL ?? "gpt-6-luna");
const { facts, draft } = await writer.extract(SAMPLE_TRANSCRIPT);
console.log("facts", facts);
console.log("draft", { subject: draft.subject, deadline: draft.deadline });
console.log(draft.body);

const review = await writer.critique(SAMPLE_TRANSCRIPT, draft);
console.log("review", { score: review.score, feedback: review.feedback });
```

### 8. `backend/scripts/try-transcribe.ts` — 새 파일

내용을 아는 짧은 한국어 WAV로 Gemini 전사만 확인한다(`GOOGLE_API_KEY`만 필요). 이 스크립트에 필요한 환경 변수 두 개만 Zod로 검증한다. 키가 없으면 `backend/.env에 GOOGLE_API_KEY를 넣어야 한다`로 바로 멈춘다. `z.string({ message })`는 값이 **없을 때**, `.min(1, ...)`은 **빈 문자열일 때** 쓰이는 메시지라 둘 다 지정했다.

```ts
// 3단계 ②: 내용을 아는 WAV/MP3 한 건을 Gemini로 전사한다. (GOOGLE_API_KEY 필요, 무료 등급 가능)
// 사용법: npx tsx --env-file=.env scripts/try-transcribe.ts memo.wav
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { GeminiTranscriber } from "../src/infrastructure/gemini/gemini-transcriber.js";

// 이 스크립트에 필요한 환경 변수만 검증한다. 전체 설정(config.ts)은 5단계에서 만든다.
const env = z
  .object({
    GOOGLE_API_KEY: z
      .string({ message: "backend/.env에 GOOGLE_API_KEY를 넣어야 한다" })
      .min(1, "backend/.env에 GOOGLE_API_KEY를 넣어야 한다"),
    GEMINI_AUDIO_MODEL: z.string().default("gemini-3.5-flash-lite"),
  })
  .parse(process.env);

const path = process.argv[2];
if (!path) throw new Error("오디오 파일 경로를 넘겨야 한다");

const data = await readFile(path);
// 5단계에서 매직 바이트 판별로 바꾼다. 지금은 확장자로 충분하다.
const format = path.toLowerCase().endsWith(".mp3") ? "mp3" : "wav";

const transcriber = new GeminiTranscriber(env.GEMINI_AUDIO_MODEL, env.GOOGLE_API_KEY);
console.log(await transcriber.transcribe({ data, format }));
```

## 확인하기

① 전사문 예시로 Luna만 호출한다.

```bash
cd backend && npx tsx --env-file=.env scripts/try-extract.ts
```

`facts.recipientName`이 `김민수`, `deadline`이 원문 문구(`12월 7일 오후 3시` 등)이고, `review.score`가 1~5 정수인지 본다. 스키마를 어기면 `ModelUnavailableError`가 나며 `cause`에 Zod 오류가 들어 있다.

② 내용을 아는 짧은 한국어 WAV를 녹음하고 전사한다. (예: "김민수 님께 12월 7일 오후 3시까지 회의 안건을 보내 달라고 요청해 줘")

```bash
cd backend && npx tsx --env-file=.env scripts/try-transcribe.ts ~/Desktop/memo.wav
```

③ 두 호출을 그래프에 연결한 확인은 5단계의 `main.ts`에서 한다. 미리 보고 싶다면 `scripts/run-fixed.ts`를 복사해 `FixedTranscriber`, `ScriptedMailWriter` 대신 `GeminiTranscriber`, `await OpenAiMailWriter.create(...)`를 넣고, 컨텍스트에 실제 파일 바이트를 넘겨 본다.

녹음 내용, 전사문, 추출된 수신자·용건·기한을 나란히 적어 두면 6단계 인계 자료가 된다.

## 스스로 설명해 보기

- `GeminiTranscriber`와 `OpenAiTranscriber`는 같은 `contentBlocks`를 만드는데, 실제로 전송되는 JSON은 어떻게 다른가? 그 차이를 흡수하는 것은 누구인가?
- 전사(Gemini)와 추출(OpenAI)의 공급자를 나눠도 그래프 코드가 바뀌지 않는 이유는?
- 스키마에서 `mentioned_email`을 `.optional()`로 바꾸면 무엇이 깨지는가?
- 검수 프롬프트에 기한을 따로 한 줄(`기한: ...`)로 넣은 이유는?
- 모델이 `score: 7`을 돌려주면 어느 파일의 어느 줄에서 막히는가?

## 자주 막히는 곳

- **오디오를 보냈는데 OpenAI가 400으로 거부**: 오디오 블록을 `content`에 넣었다. `contentBlocks`로 옮긴다.
- **MP3인데 WAV로 처리됨**: MIME 타입을 `audio/mpeg`로 넘겼다. `audio/mp3`로 고정한다.
- **`OPENAI_API_KEY` / `GOOGLE_API_KEY` 누락**: `--env-file=.env`를 빠뜨렸거나 `.env`의 값이 비어 있다.
- **모델 이름 오류**: `.env`의 `OPENAI_TEXT_MODEL`, `GEMINI_AUDIO_MODEL` 값을 확인한다. `gemini-3.5-flash`는 존재하지 않는 이름이다(`-lite`까지 써야 한다).
- **Gemini 429 `RESOURCE_EXHAUSTED`**: 무료 등급의 분당·일당 요청 한도를 넘었다. 잠시 기다리거나 [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)에서 현재 한도를 확인한다.
- **`ModelUnavailableError`인데 원인을 모르겠다**: `error.cause`를 출력한다. 스키마 위반이면 Zod 이슈 목록이, 네트워크 문제면 SDK 오류가 들어 있다.
