# 5단계. REST API 검증

> 완료 기준: 터미널에서 실제 WAV POST, GET 이력, 파일 오류, 검토 보류 사례를 확인하고 대표 응답을 남긴다.

## 계약 요약 (PLAN과 동일)

| 요청 | 성공 | 오류 |
| --- | --- | --- |
| `POST /v1/voice-mail/process` (multipart: `audio`, `thread_id`) | 200 + `simulated_sent` 또는 `needs_review` 요약 | 400 `INVALID_FORM`(필드 누락) · `INVALID_REQUEST`(UUID 등 규칙), 409 중복 ID, 413 5 MiB 초과, 415 형식, 502 모델 실패 |
| `GET /v1/voice-mail/:threadId/history` | 200 + `latest`, `completed`, `checkpoints[]` | 400 UUID 아님, 404 없는 스레드 |

400 응답은 `{ "code", "message", "fields": { "필드": ["이유"] } }` 형태로, Zod의 `fieldErrors`를 그대로 담는다.

PLAN의 503(저장소 장애)은 이 참고 코드에서 500으로 처리된다. 확장 과제로 남긴다(아래 참고).

## 파일 (타이핑 순서)

### 1. `backend/src/config.ts` — 새 파일

**Zod 경계 ⑥: 환경 변수.** 시작할 때 Zod로 한 번 검증하면 키 누락을 첫 요청이 아니라 기동 시점에 알 수 있다. `z.coerce.number()`는 문자열 `"4000"`을 숫자로 바꾼다. 음성 전사에 쓰는 `GOOGLE_API_KEY`와 `GEMINI_AUDIO_MODEL`도 여기서 검증한다.

```ts
import { z } from "zod";

const EnvSchema = z.object({
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  OPENAI_API_KEY: z
    .string({ message: "OPENAI_API_KEY를 backend/.env에 넣어야 한다" })
    .min(1, "OPENAI_API_KEY를 backend/.env에 넣어야 한다"),
  OPENAI_TEXT_MODEL: z.string().default("gpt-6-luna"),
  // 음성 전사는 Gemini가 맡는다. Google AI Studio에서 발급한 키.
  GOOGLE_API_KEY: z
    .string({ message: "GOOGLE_API_KEY를 backend/.env에 넣어야 한다" })
    .min(1, "GOOGLE_API_KEY를 backend/.env에 넣어야 한다"),
  GEMINI_AUDIO_MODEL: z.string().default("gemini-3.5-flash-lite"),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return EnvSchema.parse(env);
}
```

### 2. `backend/src/presentation/http/error-codes.ts` — 새 파일

**공통 오류 코드 표.** 클라이언트가 분기할 안정적인 코드와 그 HTTP 상태를 한 곳에 모은다. `as const`와 `keyof typeof`로 코드 목록에서 `ErrorCode` 타입을 끌어내므로, 표에 없는 코드는 컴파일되지 않는다. 전체 설명은 [error-codes.md](./error-codes.md)에 있다.

```ts
// 클라이언트(Next.js, 향후 MCP)가 분기에 쓰는 안정적인 오류 코드. 메시지는 바뀌어도 코드는 바꾸지 않는다.
// 코드가 상태 코드를 결정하므로, 같은 코드가 다른 상태로 나가는 일이 없다.
export const ERROR_STATUS = {
  INVALID_FORM: 400, // multipart 필드 누락·타입 오류 (HTTP 폼 스키마)
  INVALID_REQUEST: 400, // 유스케이스 규칙 위반: thread_id가 UUID가 아님 (HTTP의 빈 파일은 형식 판별에서 415)
  BAD_REQUEST: 400, // Fastify가 거절한 요청 (지원하지 않는 Content-Type 등)
  THREAD_NOT_FOUND: 404, // 저장된 실행 이력이 없음
  DUPLICATE_THREAD: 409, // 이미 사용했거나 처리 중인 thread_id
  AUDIO_TOO_LARGE: 413, // 5 MiB 초과
  UNSUPPORTED_AUDIO: 415, // WAV/MP3가 아님 (매직 바이트 기준)
  INTERNAL: 500, // 예상하지 못한 서버 오류
  MODEL_UNAVAILABLE: 502, // OpenAI·Gemini 호출 실패 또는 응답 스키마 위반
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ErrorResponse {
  code: ErrorCode;
  message: string;
  fields?: Record<string, string[] | undefined>;
}
```

### 3. `backend/src/presentation/http/http-error.ts` — 새 파일

HTTP 계층에서만 쓰는 오류. 생성자는 **코드만** 받고 상태 코드는 `ERROR_STATUS`에서 꺼낸다. 그래서 `UNSUPPORTED_AUDIO`가 실수로 400으로 나가는 일이 생기지 않는다. `toResponse()`가 모든 오류 응답의 모양 `{ code, message, fields? }`를 만든다.

```ts
import { ERROR_STATUS, type ErrorCode, type ErrorResponse } from "./error-codes.js";

export class HttpError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly fields?: ErrorResponse["fields"],
  ) {
    super(message);
  }

  get statusCode(): number {
    return ERROR_STATUS[this.code];
  }

  toResponse(): ErrorResponse {
    return { code: this.code, message: this.message, fields: this.fields };
  }
}
```

### 4. `backend/src/presentation/http/audio-format.ts` — 새 파일

확장자와 Content-Type은 클라이언트가 바꿀 수 있다. WAV는 `RIFF....WAVE`, MP3는 `ID3` 또는 프레임 동기 비트(`0xFFE`)로 시작하는지 파일 앞부분을 본다.

```ts
import type { AudioFormat } from "../../application/ports.js";

// 확장자나 Content-Type은 클라이언트가 마음대로 붙일 수 있다. 파일 앞부분(매직 바이트)으로 판별한다.
export function detectAudioFormat(bytes: Uint8Array): AudioFormat | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (bytes.length >= 3 && ascii(0, 3) === "ID3") return "mp3";
  if (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) return "mp3";
  return null;
}
```

### 5. `backend/src/presentation/http/app.ts` — 새 파일

**Zod 경계 ⑦: HTTP 폼.** HTTP 계층은 *모양*(두 필드가 있고 `thread_id`는 문자열, `audio`는 Buffer)만 `ProcessFormSchema`로 보고, UUID 같은 *규칙*은 유스케이스에 맡긴다. 오류 처리기는 `toHttpError()` 한 함수에서 계층별 오류를 공통 코드로 바꾸고, **ZodError를 전역으로 400에 묶지 않는다**. 모델 응답이나 DB 행 검증 실패까지 클라이언트 잘못(400)으로 보이게 되기 때문이다. `buildApp()`은 `listen()`하지 않은 앱을 돌려준다. 그래서 테스트가 `app.inject()`로 포트 없이 요청을 보낼 수 있다. `request.parts()`로 필드 순서와 상관없이 `thread_id`와 `audio`를 받는다. `audio`가 아닌 이름의 파일 파트(예: `-F file=@memo.wav`)도 `toBuffer()`로 읽어서 버린다. 읽지 않은 파일 스트림이 남으면 순회가 끝나지 않아 400이 아니라 **무응답**이 된다(리뷰에서 실제 HTTP로 재현했다). **검증을 모두 통과한 요청만** 유스케이스를 호출한다.

```ts
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import {
  DuplicateThreadError,
  InvalidCommandError,
  ModelUnavailableError,
} from "../../application/errors.js";
import type { GetVoiceMailHistory } from "../../application/get-voice-mail-history.js";
import type { ProcessVoiceMail } from "../../application/process-voice-mail.js";
import { detectAudioFormat } from "./audio-format.js";
import { HttpError } from "./http-error.js";

export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;

export interface AppDeps {
  processVoiceMail: ProcessVoiceMail;
  getHistory: GetVoiceMailHistory;
}

// HTTP 계층은 "폼의 모양"만 본다: 두 필드가 있고 타입이 맞는가. UUID 같은 규칙은 유스케이스가 본다.
const ProcessFormSchema = z.object({
  thread_id: z.string({ message: "thread_id 필드가 필요하다" }),
  audio: z.instanceof(Buffer, { message: "audio 파일이 필요하다" }),
});

export function buildApp(deps: AppDeps, options: { logger?: boolean } = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });
  app.register(multipart, { limits: { fileSize: MAX_AUDIO_BYTES, files: 1 } });

  app.post("/v1/voice-mail/process", async (request) => {
    if (!request.isMultipart()) {
      throw new HttpError("INVALID_FORM", "multipart/form-data가 필요하다");
    }

    const raw: Record<string, unknown> = {};
    for await (const part of request.parts()) {
      if (part.type === "file" && part.fieldname === "audio") {
        raw.audio = await part.toBuffer(); // 한도를 넘으면 여기서 RequestFileTooLargeError
      } else if (part.type === "field" && part.fieldname === "thread_id") {
        raw.thread_id = part.value;
      } else if (part.type === "file") {
        // 이름이 다른 파일도 끝까지 읽어야 다음 파트로 넘어간다. 읽지 않으면 요청이 응답 없이 멈춘다.
        await part.toBuffer();
      }
    }

    const form = ProcessFormSchema.safeParse(raw);
    if (!form.success) {
      throw new HttpError(
        "INVALID_FORM",
        "폼 필드가 올바르지 않다",
        z.flattenError(form.error).fieldErrors,
      );
    }

    const format = detectAudioFormat(form.data.audio);
    if (!format) throw new HttpError("UNSUPPORTED_AUDIO", "WAV 또는 MP3만 처리한다");

    return deps.processVoiceMail.execute({
      threadId: form.data.thread_id,
      audio: { data: form.data.audio, format },
    });
  });

  app.get<{ Params: { threadId: string } }>("/v1/voice-mail/:threadId/history", async (request) => {
    const history = await deps.getHistory.execute(request.params.threadId);
    if (!history) throw new HttpError("THREAD_NOT_FOUND", "저장된 실행 이력이 없다");
    return history;
  });

  // 모든 오류 응답은 { code, message, fields? } 한 가지 모양이다. 상태 코드는 ERROR_STATUS가 정한다.
  app.setErrorHandler((error, request, reply) => {
    const httpError = toHttpError(error, app.multipartErrors.RequestFileTooLargeError);
    if (httpError.statusCode >= 500) request.log.error({ err: error }, httpError.message);
    return reply.status(httpError.statusCode).send(httpError.toResponse());
  });

  return app;
}

// 계층마다 다른 오류를 공통 오류 코드 하나로 바꾸는 곳. 새 오류 종류는 여기에만 추가한다.
function toHttpError(error: unknown, FileTooLarge: new (...args: never[]) => Error): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof InvalidCommandError) {
    // ZodError를 전역으로 400에 묶지 않는다. 모델 응답·DB 행 검증 실패는 클라이언트 잘못이 아니기 때문이다.
    return new HttpError("INVALID_REQUEST", error.message, error.fieldErrors);
  }
  if (error instanceof FileTooLarge) {
    return new HttpError("AUDIO_TOO_LARGE", "파일은 5 MiB 이하여야 한다");
  }
  if (error instanceof DuplicateThreadError)
    return new HttpError("DUPLICATE_THREAD", error.message);
  if (error instanceof ModelUnavailableError)
    return new HttpError("MODEL_UNAVAILABLE", error.message);
  const statusCode = (error as { statusCode?: number }).statusCode;
  if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
    // Fastify가 직접 만든 요청 오류(잘못된 Content-Type 등)
    return new HttpError("BAD_REQUEST", (error as Error).message);
  }
  return new HttpError("INTERNAL", "처리 중 오류가 발생했다");
}
```

### 6. `backend/src/main.ts` — 새 파일

조립 지점(composition root). 실제 구현을 만드는 곳은 여기 하나뿐이다. 전사는 Gemini, 추출·검수·보완은 OpenAI로 **공급자를 섞어** 조립한다. 체크포인터와 주소록이 **풀 하나를 공유**하므로 종료 때 `pool.end()` 한 번이면 된다. 풀은 [4단계의 `createPool()`](./04-postgres.md)로 만든다. 'error' 리스너가 없으면 놀고 있는 연결이 끊길 때 프로세스가 죽는다. 순서: `setup()` → 그래프 컴파일 → `listen()`.

```ts
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { GetVoiceMailHistory } from "./application/get-voice-mail-history.js";
import { ProcessVoiceMail } from "./application/process-voice-mail.js";
import { loadConfig } from "./config.js";
import { GeminiTranscriber } from "./infrastructure/gemini/gemini-transcriber.js";
import { buildVoiceMailGraph } from "./infrastructure/graph/build-graph.js";
import { LangGraphVoiceMailWorkflow } from "./infrastructure/graph/langgraph-voice-mail-workflow.js";
import { SimulatedMailSender } from "./infrastructure/memory/simulated-mail-sender.js";
import { OpenAiMailWriter } from "./infrastructure/openai/openai-mail-writer.js";
import { createPool } from "./infrastructure/postgres/create-pool.js";
import { PgContactRepository } from "./infrastructure/postgres/pg-contact-repository.js";
import { buildApp } from "./presentation/http/app.js";

// 조립 지점(composition root): 실제 구현을 여기서만 생성해 주입한다.
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, (error) => {
  // 놀고 있던 연결이 끊긴 경우. 다음 요청에서 풀이 새 연결을 만든다.
  console.error("PostgreSQL 유휴 연결 오류:", error.message);
});

const checkpointer = new PostgresSaver(pool);
await checkpointer.setup();
const contacts = new PgContactRepository(pool);
await contacts.setup();

const graph = buildVoiceMailGraph(
  {
    // 전사는 Gemini, 추출·검수·보완은 OpenAI. 포트가 같아서 공급자를 섞어도 그래프는 모른다.
    transcriber: new GeminiTranscriber(config.GEMINI_AUDIO_MODEL, config.GOOGLE_API_KEY),
    writer: await OpenAiMailWriter.create(config.OPENAI_TEXT_MODEL),
    contacts,
    sender: new SimulatedMailSender(),
  },
  checkpointer,
);
const workflow = new LangGraphVoiceMailWorkflow(graph);

const app = buildApp(
  {
    processVoiceMail: new ProcessVoiceMail(workflow),
    getHistory: new GetVoiceMailHistory(workflow),
  },
  { logger: true },
);

app.addHook("onClose", async () => {
  await pool.end(); // 체크포인터와 주소록이 같은 풀을 쓰므로 한 번만 닫는다.
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

await app.listen({ host: config.HOST, port: config.PORT });
```

### 7. `backend/test/stage5-http.test.ts` — 새 파일

마지막 테스트는 필드 누락(400 `INVALID_FORM`), UUID 오류(400 `INVALID_REQUEST`), 잘못된 경로 파라미터(400)가 모두 `fields`로 이유를 알려 주는지 확인한다. `FormData`를 `Request`에 넣고 `arrayBuffer()`를 읽으면 multipart 본문과 boundary가 든 Content-Type을 라이브러리 없이 얻을 수 있다.

```ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { GetVoiceMailHistory } from "../src/application/get-voice-mail-history.js";
import { ProcessVoiceMail } from "../src/application/process-voice-mail.js";
import { Contact } from "../src/domain/contact.js";
import { buildVoiceMailGraph } from "../src/infrastructure/graph/build-graph.js";
import { LangGraphVoiceMailWorkflow } from "../src/infrastructure/graph/langgraph-voice-mail-workflow.js";
import { InMemoryContactRepository } from "../src/infrastructure/memory/in-memory-contact-repository.js";
import { SimulatedMailSender } from "../src/infrastructure/memory/simulated-mail-sender.js";
import { MAX_AUDIO_BYTES, buildApp } from "../src/presentation/http/app.js";
import { ERROR_STATUS, type ErrorCode } from "../src/presentation/http/error-codes.js";
import { FixedTranscriber, ScriptedMailWriter } from "./fakes.js";

const WAV_HEADER = Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1");

function setup(scores: number[]) {
  const writer = new ScriptedMailWriter(scores);
  const graph = buildVoiceMailGraph(
    {
      transcriber: new FixedTranscriber(),
      writer,
      contacts: new InMemoryContactRepository([Contact.create("김민수", "minsu@example.com")]),
      sender: new SimulatedMailSender(() => {}),
    },
    new MemorySaver(),
  );
  const workflow = new LangGraphVoiceMailWorkflow(graph);
  const app = buildApp({
    processVoiceMail: new ProcessVoiceMail(workflow),
    getHistory: new GetVoiceMailHistory(workflow),
  });
  return { app, writer };
}

// FormData를 Request에 넣으면 multipart 본문과 boundary가 든 Content-Type을 얻을 수 있다.
async function multipart(fields: { threadId?: string; audio?: Buffer; filename?: string }) {
  const form = new FormData();
  if (fields.threadId) form.append("thread_id", fields.threadId);
  if (fields.audio)
    form.append("audio", new Blob([new Uint8Array(fields.audio)]), fields.filename ?? "memo.wav");
  const request = new Request("http://local", { method: "POST", body: form });
  return {
    payload: Buffer.from(await request.arrayBuffer()),
    headers: { "content-type": request.headers.get("content-type") ?? "" },
  };
}

test("WAV 업로드 → 200 모의 발송, 이력 GET → 200", async () => {
  const { app } = setup([4]);
  const threadId = randomUUID();
  const post = await app.inject({
    method: "POST",
    url: "/v1/voice-mail/process",
    ...(await multipart({ threadId, audio: WAV_HEADER })),
  });
  assert.equal(post.statusCode, 200);
  assert.equal(post.json().status, "simulated_sent");

  const get = await app.inject({ method: "GET", url: `/v1/voice-mail/${threadId}/history` });
  assert.equal(get.statusCode, 200);
  assert.equal(get.json().completed, true);
});

test("검토 보류도 200이며 status로 구분한다", async () => {
  const { app } = setup([2, 3, 3]);
  const res = await app.inject({
    method: "POST",
    url: "/v1/voice-mail/process",
    ...(await multipart({ threadId: randomUUID(), audio: WAV_HEADER })),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, "needs_review");
  assert.equal(res.json().iteration_count, 2);
});

test("오류 응답: 400, 415, 413, 409, 404 — 거절된 요청은 그래프를 호출하지 않는다", async () => {
  const { app, writer } = setup([4]);
  const post = async (fields: Parameters<typeof multipart>[0]) =>
    app.inject({ method: "POST", url: "/v1/voice-mail/process", ...(await multipart(fields)) });

  assert.equal((await post({ threadId: "not-a-uuid", audio: WAV_HEADER })).statusCode, 400);
  assert.equal(
    (await post({ threadId: randomUUID(), audio: Buffer.from("hello text") })).statusCode,
    415,
  );
  const big = Buffer.concat([WAV_HEADER, Buffer.alloc(MAX_AUDIO_BYTES)]);
  assert.equal((await post({ threadId: randomUUID(), audio: big })).statusCode, 413);
  assert.equal(writer.critiqueCalls, 0);

  const threadId = randomUUID();
  assert.equal((await post({ threadId, audio: WAV_HEADER })).statusCode, 200);
  const dup = await post({ threadId, audio: WAV_HEADER });
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.json().code, "DUPLICATE_THREAD");

  const missing = await app.inject({
    method: "GET",
    url: `/v1/voice-mail/${randomUUID()}/history`,
  });
  assert.equal(missing.statusCode, 404);
});

test("Zod 검증 응답: 필드 누락과 UUID 오류는 400과 fields로 알려 준다", async () => {
  const { app, writer } = setup([4]);

  const noAudio = await app.inject({
    method: "POST",
    url: "/v1/voice-mail/process",
    ...(await multipart({ threadId: randomUUID() })),
  });
  assert.equal(noAudio.statusCode, 400);
  assert.equal(noAudio.json().code, "INVALID_FORM");
  assert.ok(noAudio.json().fields.audio);

  const badId = await app.inject({
    method: "POST",
    url: "/v1/voice-mail/process",
    ...(await multipart({ threadId: "not-a-uuid", audio: WAV_HEADER })),
  });
  assert.equal(badId.statusCode, 400);
  assert.equal(badId.json().code, "INVALID_REQUEST");
  assert.ok(badId.json().fields.threadId);

  const badParam = await app.inject({ method: "GET", url: "/v1/voice-mail/not-a-uuid/history" });
  assert.equal(badParam.statusCode, 400);
  assert.equal(writer.critiqueCalls, 0);
});

test("공통 오류 형식: 모든 오류는 { code, message }이고 상태 코드는 ERROR_STATUS와 같다", async () => {
  const { app } = setup([4]);
  const responses = [
    await app.inject({
      method: "POST",
      url: "/v1/voice-mail/process",
      payload: "{}",
      headers: { "content-type": "application/json" },
    }),
    await app.inject({
      method: "POST",
      url: "/v1/voice-mail/process",
      ...(await multipart({ threadId: randomUUID(), audio: Buffer.from("text") })),
    }),
    await app.inject({ method: "GET", url: `/v1/voice-mail/${randomUUID()}/history` }),
    await app.inject({ method: "GET", url: "/v1/voice-mail/not-a-uuid/history" }),
  ];
  for (const res of responses) {
    const body = res.json() as { code: ErrorCode; message: string };
    assert.equal(typeof body.message, "string");
    assert.equal(res.statusCode, ERROR_STATUS[body.code], `${body.code}의 상태 코드`);
  }
});
```

## 확인하기

자동 테스트를 먼저 돌린다.

```bash
npm test -w backend
```

서버를 띄운다(Gemini 전사, OpenAI 텍스트 작업, PostgreSQL 사용. 학습용 `voice_mail` DB에 테이블이 생긴다). `OPENAI_API_KEY`와 `GOOGLE_API_KEY`가 모두 있어야 기동한다.

```bash
npm run dev -w backend
```

다른 터미널의 **프로젝트 루트**에서 요청을 보낸다. `THREAD`는 매번 새 UUID다.

```bash
THREAD=$(uuidgen | tr A-Z a-z); curl -s -X POST http://127.0.0.1:4000/v1/voice-mail/process -F thread_id=$THREAD -F audio=@$HOME/Desktop/memo.wav | tee /tmp/process.json
```

```bash
curl -s http://127.0.0.1:4000/v1/voice-mail/$THREAD/history
```

```bash
curl -s -X POST http://127.0.0.1:4000/v1/voice-mail/process -F thread_id=$(uuidgen | tr A-Z a-z) -F audio=@backend/package.json
```

```bash
curl -s -X POST http://127.0.0.1:4000/v1/voice-mail/process -F thread_id=$THREAD -F audio=@$HOME/Desktop/memo.wav
```

```bash
curl -s -X POST http://127.0.0.1:4000/v1/voice-mail/process -F thread_id=not-a-uuid -F audio=@$HOME/Desktop/memo.wav
```

순서대로 200(처리 결과), 200(이력), 415(`UNSUPPORTED_AUDIO`), 409(`DUPLICATE_THREAD`), 400(`INVALID_REQUEST`, `fields.threadId`)을 기대한다. 서버를 `Ctrl+C`로 끄고 다시 켠 뒤 같은 `$THREAD`의 이력을 다시 조회해 4단계 완료 기준도 HTTP로 확인한다.

**검토 보류 사례**: 이름만 말하고 주소록에 없는 사람(예: "최유나 님께 내일까지 견적서 요청해 줘")을 녹음해 보내면 `contact_status: "unresolved"`, `status: "needs_review"`가 나온다. 각 사례의 요청과 응답을 6단계 인계 자료로 저장해 둔다.

## 스스로 설명해 보기

- 413은 `toBuffer()`에서, 415는 우리 코드에서 난다. 둘 다 그래프를 호출하기 전이라는 것을 테스트의 어느 단언이 보장하는가?
- `buildApp()`과 `main.ts`를 분리하지 않았다면 HTTP 테스트를 어떻게 써야 했을까?
- `needs_review`를 4xx가 아니라 200으로 돌려주는 이유는?
- `INVALID_FORM`과 `INVALID_REQUEST`는 각각 어느 계층의 어느 스키마에서 나오는가? 둘을 하나로 합치면 무엇을 잃는가?

## 확장 과제

- **503 매핑**: `PgContactRepository`의 쿼리 실패를 `StorageUnavailableError`(application)로 감싸고 오류 처리기에서 503으로 바꾼다. 체크포인터 오류는 `LangGraphVoiceMailWorkflow`에서 감쌀 수 있다.
- **MIME 교차 확인**: 매직 바이트와 업로드 파일의 `mimetype`이 다르면 415로 거절한다.
