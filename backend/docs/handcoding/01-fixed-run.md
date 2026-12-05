# 1단계. 고정 데이터로 완주

> 완료 기준: 한 건에서 **수신 주소, 초안, 점수 4, 보완 0회, 모의 발송 한 건**을 확인하고, 어떤 노드가 각 필드를 채웠는지 설명할 수 있다.

실제 모델도 DB도 없이, 포트(인터페이스)에 **테스트 대역**을 꽂아 그래프를 끝까지 돌린다. 그래프는 일부러 분기 없는 직선으로 만든다.

```mermaid
flowchart LR
    S([START]) --> A[process_audio] --> C[sync_contacts] --> Q[critique_draft] --> M[send_email] --> E([END])
```

## 이 단계에서 익히는 것

- **값 객체**: 잘못된 값은 객체로 만들어지지 않는다(`EmailAddress`, `DraftReview`).
- **포트와 대역**: `Transcriber`, `MailWriter` 같은 인터페이스만 있으면 모델 없이 흐름을 검증할 수 있다.
- **LangGraph 상태**: 노드는 상태 전체가 아니라 **바꾼 필드만** 돌려주고, LangGraph가 합친다.
- **실행 컨텍스트**: 오디오 바이트처럼 체크포인트에 남기면 안 되는 값은 `context`로 보낸다.
- **Zod 경계 ①·②**: 입력 타입을 스키마에서 끌어내고(`z.infer`), LangGraph가 상태·컨텍스트를 런타임 검증하게 한다.

## 파일 (타이핑 순서)

### 1. `backend/src/domain/domain-error.ts` — 새 파일

도메인 규칙 위반을 다른 오류(네트워크, 버그)와 구별하기 위한 전용 타입이다. 나중에 HTTP 계층이 `instanceof`로 갈라 쓴다.

```ts
export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DomainError";
  }
}
```

### 2. `backend/src/domain/email-address.ts` — 새 파일

생성자를 `private`으로 막고 `create()`만 열어 두면 **형식이 틀린 주소는 객체로 존재할 수 없다**(값 객체). 비교는 문자열 `===` 대신 `equals()`로 한다. 정규식은 느슨하게 `^[^\s@]+@…`로 쓰기 쉽지만, 그러면 한글 로컬 파트 같은 주소를 도메인이 받아들이고 나중에 그래프 상태의 `z.email()`이 거부한다. 도메인이 받는 값은 상태에도 실려야 하므로 두 규칙을 맞춘다.

```ts
import { DomainError } from "./domain-error.js";

// 그래프 상태의 z.email()과 같은 ASCII 규칙이다. 도메인이 더 느슨하면 주소록에 저장된 뒤
// 체크포인트 검증에서 실패해 이후 요청이 모두 500이 된다(실제 음성 전사의 "민수@example.com"에서 발생).
const EMAIL_PATTERN =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

export class EmailAddress {
  private constructor(readonly value: string) {}

  static create(raw: string): EmailAddress {
    const normalized = raw.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) {
      throw new DomainError(`유효하지 않은 이메일 주소: ${raw}`);
    }
    return new EmailAddress(normalized);
  }

  equals(other: EmailAddress): boolean {
    return this.value === other.value;
  }
}
```

### 3. `backend/src/domain/contact.ts` — 새 파일

주소 변경은 기존 객체를 고치지 않고 `withEmail()`로 새 객체를 돌려준다. 불변 객체라 저장소 대역에서 "바뀌기 전 객체"를 그대로 비교할 수 있다.

```ts
import { DomainError } from "./domain-error.js";
import { EmailAddress } from "./email-address.js";

export class Contact {
  private constructor(
    readonly name: string,
    readonly email: EmailAddress,
  ) {}

  static create(name: string, email: string): Contact {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      throw new DomainError("연락처 이름이 비어 있다");
    }
    return new Contact(trimmed, EmailAddress.create(email));
  }

  withEmail(email: EmailAddress): Contact {
    return new Contact(this.name, email);
  }
}
```

### 4. `backend/src/domain/email-draft.ts` — 새 파일

`revise()`는 제목·본문만 받는다. **기한을 바꿀 방법 자체가 없으므로** 보완 루프가 원문 기한을 잃어버릴 수 없다(PLAN의 '원문 사실 보존').

```ts
import { DomainError } from "./domain-error.js";

export class EmailDraft {
  private constructor(
    readonly subject: string,
    readonly body: string,
    readonly deadline: string | null,
  ) {}

  static create(subject: string, body: string, deadline: string | null): EmailDraft {
    if (subject.trim().length === 0 || body.trim().length === 0) {
      throw new DomainError("메일 제목과 본문은 비어 있을 수 없다");
    }
    return new EmailDraft(subject.trim(), body.trim(), deadline);
  }

  // 보완은 제목·본문만 바꾸고, 원문에서 온 기한은 그대로 둔다.
  revise(subject: string, body: string): EmailDraft {
    return EmailDraft.create(subject, body, this.deadline);
  }
}
```

### 5. `backend/src/domain/draft-review.ts` — 새 파일

점수 범위(1~5 정수)와 통과 기준(4점)을 한 클래스에 모은다. 모델이 6점이나 3.5점을 돌려줘도 여기서 막힌다.

```ts
import { DomainError } from "./domain-error.js";

export const PASSING_SCORE = 4;

export class DraftReview {
  private constructor(
    readonly score: number,
    readonly feedback: string,
  ) {}

  static create(score: number, feedback: string): DraftReview {
    if (!Number.isInteger(score) || score < 1 || score > 5) {
      throw new DomainError(`검수 점수는 1~5 정수여야 한다: ${score}`);
    }
    return new DraftReview(score, feedback);
  }

  passes(): boolean {
    return this.score >= PASSING_SCORE;
  }
}
```

### 6. `backend/src/application/schemas.ts` — 새 파일

**첫 Zod 경계.** 유스케이스로 들어오는 오디오의 규칙(비어 있지 않은 바이트, `wav`/`mp3`)을 스키마로 둔다. 같은 스키마를 그래프의 실행 컨텍스트 검증에도 다시 쓴다. `z.instanceof(Uint8Array)` 대신 `z.custom<Uint8Array>(검사 함수)`를 쓰는 이유는 `Buffer`와의 타입 호환 때문이다.

```ts
import { z } from "zod";

// 유스케이스로 들어오는 값의 규칙. HTTP든 향후 MCP든 같은 규칙을 통과해야 한다.
export const AudioFormatSchema = z.enum(["wav", "mp3"]);

export const AudioInputSchema = z.object({
  data: z.custom<Uint8Array>((value) => value instanceof Uint8Array && value.byteLength > 0, {
    message: "audio가 비어 있거나 바이트 배열이 아니다",
  }),
  format: AudioFormatSchema,
});
```

### 7. `backend/src/application/ports.ts` — 새 파일

애플리케이션이 **필요로 하는 능력**만 인터페이스로 적는다(포트). `AudioInput` 타입은 직접 쓰지 않고 `z.infer`로 스키마에서 끌어낸다. 그래서 검사 규칙과 타입이 어긋날 수 없다. OpenAI·PostgreSQL 구현은 3·4단계에서 이 인터페이스를 구현한다. 그래서 1단계는 가짜 구현(테스트 대역)만으로 끝까지 돈다.

```ts
import type { z } from "zod";
import type { Contact } from "../domain/contact.js";
import type { DraftReview } from "../domain/draft-review.js";
import type { EmailAddress } from "../domain/email-address.js";
import type { EmailDraft } from "../domain/email-draft.js";
import type { AudioFormatSchema, AudioInputSchema } from "./schemas.js";

// 타입을 스키마에서 끌어내면 "검사하는 규칙"과 "컴파일 타입"이 어긋나지 않는다.
export type AudioFormat = z.infer<typeof AudioFormatSchema>;
export type AudioInput = z.infer<typeof AudioInputSchema>;

// 전사문에서 뽑아낸 사실. 원문에 없으면 null.
export interface MailFacts {
  recipientName: string | null;
  mentionedEmail: string | null;
  emailChangeRequested: boolean;
  purpose: string | null;
  deadline: string | null;
}

export interface ExtractionResult {
  facts: MailFacts;
  draft: EmailDraft;
}

export interface Transcriber {
  transcribe(audio: AudioInput): Promise<string>;
}

export interface MailWriter {
  extract(transcript: string): Promise<ExtractionResult>;
  critique(transcript: string, draft: EmailDraft): Promise<DraftReview>;
  refine(transcript: string, draft: EmailDraft, review: DraftReview): Promise<EmailDraft>;
}

export interface ContactRepository {
  findByName(name: string): Promise<Contact[]>;
  add(contact: Contact): Promise<void>;
  changeEmail(contact: Contact, email: EmailAddress): Promise<void>;
}

export interface SentMail {
  threadId: string;
  to: string;
  subject: string;
  body: string;
}

export interface MailSender {
  send(mail: SentMail): Promise<void>;
}
```

### 8. `backend/src/application/sync-recipient.ts` — 새 파일

PLAN의 `sync_contacts` 규칙(일치·신규 등록·명시적 변경·동명이인·주소 미상)을 그래프와 무관한 순수 함수로 둔다. 노드는 이 함수를 호출만 한다.

```ts
import { Contact } from "../domain/contact.js";
import { DomainError } from "../domain/domain-error.js";
import { EmailAddress } from "../domain/email-address.js";
import type { ContactRepository, MailFacts } from "./ports.js";

export type ContactStatus = "matched" | "created" | "updated" | "unresolved";

export interface RecipientResolution {
  status: ContactStatus;
  email: string | null;
  reason: string | null;
}

const unresolved = (reason: string): RecipientResolution => ({
  status: "unresolved",
  email: null,
  reason,
});

export async function syncRecipient(
  contacts: ContactRepository,
  facts: MailFacts,
): Promise<RecipientResolution> {
  if (!facts.recipientName) return unresolved("수신자 이름을 찾지 못했다");

  let mentioned: EmailAddress | null = null;
  if (facts.mentionedEmail) {
    try {
      mentioned = EmailAddress.create(facts.mentionedEmail);
    } catch (error) {
      if (error instanceof DomainError) return unresolved("음성에 나온 이메일 형식이 잘못됐다");
      throw error;
    }
  }

  const found = await contacts.findByName(facts.recipientName);

  if (found.length > 1) return unresolved("같은 이름의 연락처가 여러 명이다");

  if (found.length === 0) {
    if (!mentioned) return unresolved("새 수신자의 이메일을 알 수 없다");
    await contacts.add(Contact.create(facts.recipientName, mentioned.value));
    return { status: "created", email: mentioned.value, reason: null };
  }

  const [contact] = found as [Contact];
  if (!mentioned || mentioned.equals(contact.email)) {
    return { status: "matched", email: contact.email.value, reason: null };
  }
  if (facts.emailChangeRequested) {
    await contacts.changeEmail(contact, mentioned);
    return { status: "updated", email: mentioned.value, reason: null };
  }
  return unresolved("주소록과 다른 이메일이 언급됐지만 변경 요청이 없다");
}
```

### 9. `backend/src/infrastructure/graph/state.ts` — 새 파일

Python `TypedDict`에 해당한다. 필드마다 Zod 스키마와 기본값을 주면 `typeof VoiceMailState.State`(읽기용)와 `.Update`(노드가 반환할 부분 상태) 타입이 자동으로 생긴다. 오디오 바이트는 **상태가 아니라 `VoiceMailContext`**에 둔다. 실제로 체크포인트 바이트를 열어 보면 전사문은 저장되지만 오디오는 저장되지 않는다.

**Zod 경계 ②:** LangGraph는 이 스키마로 **입력, 노드가 반환한 부분 상태, 컨텍스트를 런타임에 검증**한다(직접 확인함). 노드가 `quality_score: 3.5`를 돌려주면 `Validation failed for field "quality_score"`로 실행이 멈춘다. 그래서 `min(1).max(5)`, `z.email()`처럼 규칙을 좁혀 둘수록 버그가 체크포인트에 저장되기 전에 잡힌다.

```ts
import { StateSchema } from "@langchain/langgraph";
import { z } from "zod";
import { AudioInputSchema } from "../../application/schemas.js";

const nullableText = () => z.string().nullable().default(null);

// 체크포인트에 저장되는 값만 둔다. LangGraph는 입력과 노드가 반환한 부분 상태를 이 스키마로 런타임 검증한다.
// 오디오 바이트·DB 연결은 실행 컨텍스트로 보낸다.
export const VoiceMailState = new StateSchema({
  transcript: nullableText(),
  recipient_name: nullableText(),
  mentioned_email: nullableText(),
  email_change_requested: z.boolean().default(false),
  purpose: nullableText(),
  deadline: nullableText(),
  recipient_email: z.email().nullable().default(null),
  contact_status: z.enum(["matched", "created", "updated", "unresolved"]).nullable().default(null),
  subject: nullableText(),
  body: nullableText(),
  quality_score: z.number().int().min(1).max(5).nullable().default(null),
  feedback: nullableText(),
  iteration_count: z.number().int().min(0).default(0),
  status: z.enum(["processing", "simulated_sent", "needs_review"]).default("processing"),
  review_reason: nullableText(),
});

export type VoiceMailValues = typeof VoiceMailState.State;
export type VoiceMailUpdate = typeof VoiceMailState.Update;

// 실행마다 바뀌지만 체크포인트에는 남기지 않을 값. invoke 시작 시 이 스키마로 검증된다.
export const VoiceMailContext = z.object({
  threadId: z.string().min(1),
  audio: AudioInputSchema,
});

export type VoiceMailContextValue = z.infer<typeof VoiceMailContext>;
```

### 10. `backend/src/infrastructure/graph/nodes.ts` — 새 파일

노드 = `(state, runtime) => 부분 상태`. 의존성은 `createNodes(deps)` 클로저로 받는다. 그래서 같은 노드 코드에 가짜 모델/실제 모델을 갈아 끼울 수 있다. 체크포인트의 평평한 값(`subject`, `body`)은 노드 안에서 `EmailDraft`로 되살려 도메인 규칙을 다시 통과시킨다.

```ts
import type { Runtime } from "@langchain/langgraph";
import { EmailDraft } from "../../domain/email-draft.js";
import type {
  ContactRepository,
  MailSender,
  MailWriter,
  Transcriber,
} from "../../application/ports.js";
import { syncRecipient } from "../../application/sync-recipient.js";
import type { VoiceMailContextValue, VoiceMailUpdate, VoiceMailValues } from "./state.js";

export interface VoiceMailDeps {
  transcriber: Transcriber;
  writer: MailWriter;
  contacts: ContactRepository;
  sender: MailSender;
}

// 체크포인트의 평평한 값 → 도메인 객체. 값이 없으면 노드 순서가 잘못된 것이다.
function draftFrom(state: VoiceMailValues): EmailDraft {
  if (state.subject === null || state.body === null) {
    throw new Error("초안이 아직 없다");
  }
  return EmailDraft.create(state.subject, state.body, state.deadline);
}

function requireTranscript(state: VoiceMailValues): string {
  if (state.transcript === null) throw new Error("전사문이 아직 없다");
  return state.transcript;
}

export function createNodes(deps: VoiceMailDeps) {
  return {
    async process_audio(
      _state: VoiceMailValues,
      runtime: Runtime<VoiceMailContextValue>,
    ): Promise<VoiceMailUpdate> {
      const audio = runtime.context?.audio;
      if (!audio) throw new Error("실행 컨텍스트에 audio가 없다");
      const transcript = await deps.transcriber.transcribe(audio);
      const { facts, draft } = await deps.writer.extract(transcript);
      return {
        transcript,
        recipient_name: facts.recipientName,
        mentioned_email: facts.mentionedEmail,
        email_change_requested: facts.emailChangeRequested,
        purpose: facts.purpose,
        deadline: facts.deadline,
        subject: draft.subject,
        body: draft.body,
      };
    },

    async sync_contacts(state: VoiceMailValues): Promise<VoiceMailUpdate> {
      const result = await syncRecipient(deps.contacts, {
        recipientName: state.recipient_name,
        mentionedEmail: state.mentioned_email,
        emailChangeRequested: state.email_change_requested,
        purpose: state.purpose,
        deadline: state.deadline,
      });
      return {
        contact_status: result.status,
        recipient_email: result.email,
        review_reason: result.reason,
      };
    },

    async critique_draft(state: VoiceMailValues): Promise<VoiceMailUpdate> {
      const review = await deps.writer.critique(requireTranscript(state), draftFrom(state));
      return { quality_score: review.score, feedback: review.feedback };
    },

    async send_email(
      state: VoiceMailValues,
      runtime: Runtime<VoiceMailContextValue>,
    ): Promise<VoiceMailUpdate> {
      if (state.recipient_email === null) throw new Error("확정된 수신자가 없다");
      const draft = draftFrom(state);
      const threadId = runtime.context?.threadId;
      if (!threadId) throw new Error("실행 컨텍스트에 threadId가 없다");
      await deps.sender.send({
        threadId,
        to: state.recipient_email,
        subject: draft.subject,
        body: draft.body,
      });
      return { status: "simulated_sent" };
    },
  };
}
```

### 11. `backend/src/infrastructure/graph/build-graph.ts` — 새 파일

1단계는 일부러 **분기 없는 직선**이다. 상태가 노드를 지나며 채워지는 모습을 먼저 보고, 2단계에서 조건부 엣지를 붙인다. `StateGraph`의 두 번째 인자가 컨텍스트 스키마다. 이걸 빼면 `runtime.context`의 타입이 맞지 않아 컴파일 오류가 난다.

```ts
import { END, START, StateGraph, type BaseCheckpointSaver } from "@langchain/langgraph";
import { createNodes, type VoiceMailDeps } from "./nodes.js";
import { VoiceMailContext, VoiceMailState } from "./state.js";

// 1단계: 분기 없는 직선 그래프. 조건부 엣지는 2단계에서 붙인다.
export function buildVoiceMailGraph(deps: VoiceMailDeps, checkpointer?: BaseCheckpointSaver) {
  const nodes = createNodes(deps);
  return new StateGraph(VoiceMailState, VoiceMailContext)
    .addNode("process_audio", nodes.process_audio)
    .addNode("sync_contacts", nodes.sync_contacts)
    .addNode("critique_draft", nodes.critique_draft)
    .addNode("send_email", nodes.send_email)
    .addEdge(START, "process_audio")
    .addEdge("process_audio", "sync_contacts")
    .addEdge("sync_contacts", "critique_draft")
    .addEdge("critique_draft", "send_email")
    .addEdge("send_email", END)
    .compile({ checkpointer });
}

export type VoiceMailGraph = ReturnType<typeof buildVoiceMailGraph>;
```

### 12. `backend/src/infrastructure/memory/in-memory-contact-repository.ts` — 새 파일

`ContactRepository` 포트의 메모리 구현이다. 4단계에서 같은 인터페이스를 PostgreSQL로 구현한다.

```ts
import type { ContactRepository } from "../../application/ports.js";
import type { Contact } from "../../domain/contact.js";
import type { EmailAddress } from "../../domain/email-address.js";

export class InMemoryContactRepository implements ContactRepository {
  private contacts: Contact[];

  constructor(initial: Contact[] = []) {
    this.contacts = [...initial];
  }

  async findByName(name: string): Promise<Contact[]> {
    return this.contacts.filter((contact) => contact.name === name.trim());
  }

  async add(contact: Contact): Promise<void> {
    const exists = this.contacts.some(
      (saved) => saved.name === contact.name && saved.email.equals(contact.email),
    );
    if (!exists) this.contacts.push(contact);
  }

  async changeEmail(contact: Contact, email: EmailAddress): Promise<void> {
    this.contacts = this.contacts.map((saved) =>
      saved === contact ? saved.withEmail(email) : saved,
    );
  }

  all(): readonly Contact[] {
    return this.contacts;
  }
}
```

### 13. `backend/src/infrastructure/memory/simulated-mail-sender.ts` — 새 파일

명세의 '콘솔 로깅 발송'이다. `sent` 배열 덕분에 테스트가 '발송 이벤트 한 건'을 셀 수 있다.

```ts
import type { MailSender, SentMail } from "../../application/ports.js";

// 명세 §4: 실제 발송 대신 콘솔에 남긴다. 테스트에서는 sent 배열로 확인한다.
export class SimulatedMailSender implements MailSender {
  readonly sent: SentMail[] = [];

  constructor(private readonly log: (line: string) => void = console.log) {}

  async send(mail: SentMail): Promise<void> {
    this.sent.push(mail);
    this.log(`[simulated_sent] thread=${mail.threadId} to=${mail.to} subject=${mail.subject}`);
  }
}
```

### 14. `backend/test/fakes.ts` — 새 파일

테스트 대역이다. `ScriptedMailWriter([2, 3, 4])`처럼 **검수 점수를 순서대로** 주입하면 모델 없이도 보완 루프의 모든 경로를 재현할 수 있다.

```ts
import type {
  AudioInput,
  ExtractionResult,
  MailFacts,
  MailWriter,
  Transcriber,
} from "../src/application/ports.js";
import { DraftReview } from "../src/domain/draft-review.js";
import { EmailDraft } from "../src/domain/email-draft.js";

export const SAMPLE_TRANSCRIPT =
  "김민수 님께 12월 7일 오후 3시까지 회의 안건을 보내 달라고 요청해 줘";

export const SAMPLE_AUDIO: AudioInput = { data: new Uint8Array([1, 2, 3]), format: "wav" };

export class FixedTranscriber implements Transcriber {
  constructor(private readonly transcript = SAMPLE_TRANSCRIPT) {}
  async transcribe(): Promise<string> {
    return this.transcript;
  }
}

const DEFAULT_FACTS: MailFacts = {
  recipientName: "김민수",
  mentionedEmail: null,
  emailChangeRequested: false,
  purpose: "회의 안건 송부 요청",
  deadline: "12월 7일 오후 3시",
};

// 검수 점수를 순서대로 돌려주는 대역. [2, 3, 4]면 초안 2점 → 보완1 3점 → 보완2 4점.
export class ScriptedMailWriter implements MailWriter {
  critiqueCalls = 0;
  refineCalls = 0;

  constructor(
    private readonly scores: number[],
    private readonly facts: MailFacts = DEFAULT_FACTS,
  ) {}

  async extract(): Promise<ExtractionResult> {
    return {
      facts: this.facts,
      draft: EmailDraft.create(
        "회의 안건 요청",
        "김민수 님, 12월 7일 오후 3시까지 회의 안건을 보내 주세요.",
        this.facts.deadline,
      ),
    };
  }

  async critique(): Promise<DraftReview> {
    const score = this.scores[this.critiqueCalls++];
    if (score === undefined) throw new Error("준비된 점수가 부족하다");
    return DraftReview.create(score, score >= 4 ? "좋다" : "더 공손하게 다듬을 것");
  }

  async refine(_transcript: string, draft: EmailDraft): Promise<EmailDraft> {
    this.refineCalls++;
    return draft.revise(`[보완${this.refineCalls}] ${draft.subject}`, draft.body);
  }
}
```

### 15. `backend/test/stage1-fixed-run.test.ts` — 새 파일

로드맵 1단계 완료 기준(수신 주소, 초안, 점수 4, 보완 0회, 모의 발송 1건)을 그대로 단언한다. 두 번째 테스트는 빈 오디오를 넣었을 때 **노드가 하나도 실행되지 않는다**는 것(컨텍스트 Zod 검증)을 확인한다.

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { Contact } from "../src/domain/contact.js";
import { buildVoiceMailGraph } from "../src/infrastructure/graph/build-graph.js";
import { InMemoryContactRepository } from "../src/infrastructure/memory/in-memory-contact-repository.js";
import { SimulatedMailSender } from "../src/infrastructure/memory/simulated-mail-sender.js";
import { FixedTranscriber, SAMPLE_AUDIO, ScriptedMailWriter } from "./fakes.js";

test("고정 데이터 한 건: 기존 연락처, 점수 4, 보완 0회, 모의 발송 1건", async () => {
  const contacts = new InMemoryContactRepository([Contact.create("김민수", "minsu@example.com")]);
  const sender = new SimulatedMailSender(() => {});
  const graph = buildVoiceMailGraph({
    transcriber: new FixedTranscriber(),
    writer: new ScriptedMailWriter([4]),
    contacts,
    sender,
  });

  const result = await graph.invoke({}, { context: { threadId: "t-1", audio: SAMPLE_AUDIO } });

  assert.equal(result.recipient_email, "minsu@example.com");
  assert.equal(result.contact_status, "matched");
  assert.equal(result.deadline, "12월 7일 오후 3시");
  assert.equal(result.quality_score, 4);
  assert.equal(result.iteration_count, 0);
  assert.equal(result.status, "simulated_sent");
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0]?.threadId, "t-1");
});

test("Zod 검증: 컨텍스트의 오디오가 비어 있으면 그래프가 노드를 실행하지 않는다", async () => {
  const writer = new ScriptedMailWriter([4]);
  const graph = buildVoiceMailGraph({
    transcriber: new FixedTranscriber(),
    writer,
    contacts: new InMemoryContactRepository(),
    sender: new SimulatedMailSender(() => {}),
  });

  await assert.rejects(
    graph.invoke(
      {},
      { context: { threadId: "t-0", audio: { data: new Uint8Array(), format: "wav" } } },
    ),
  );
  assert.equal(writer.critiqueCalls, 0);
});
```

### 16. `backend/scripts/run-fixed.ts` — 새 파일

`streamMode: "updates"`는 **노드별로 반환한 부분 상태**를 하나씩 내보낸다. '어떤 노드가 어떤 필드를 채웠는가'를 눈으로 확인하는 도구다.

```ts
// 1단계 관찰용: 고정 데이터로 그래프를 돌리며 노드마다 어떤 필드를 채웠는지 출력한다.
import { Contact } from "../src/domain/contact.js";
import { buildVoiceMailGraph } from "../src/infrastructure/graph/build-graph.js";
import { InMemoryContactRepository } from "../src/infrastructure/memory/in-memory-contact-repository.js";
import { SimulatedMailSender } from "../src/infrastructure/memory/simulated-mail-sender.js";
import { FixedTranscriber, SAMPLE_AUDIO, ScriptedMailWriter } from "../test/fakes.js";

const scores = (process.argv[2] ?? "4").split(",").map(Number); // 예: npx tsx scripts/run-fixed.ts 2,3,3

const graph = buildVoiceMailGraph({
  transcriber: new FixedTranscriber(),
  writer: new ScriptedMailWriter(scores),
  contacts: new InMemoryContactRepository([Contact.create("김민수", "minsu@example.com")]),
  sender: new SimulatedMailSender(),
});

const stream = await graph.stream(
  {},
  { streamMode: "updates", context: { threadId: "local-demo", audio: SAMPLE_AUDIO } },
);
for await (const chunk of stream) {
  for (const [node, update] of Object.entries(chunk)) {
    console.log(`\n▶ ${node}`);
    console.log(update);
  }
}
```

## 확인하기

```bash
npm run typecheck -w backend
```

```bash
npm test -w backend
```

```bash
cd backend && npx tsx scripts/run-fixed.ts
```

`run-fixed` 출력에서 노드마다 **자기가 채운 필드만** 나오는 것을 확인한다.

```text
▶ process_audio   → transcript, recipient_name, deadline, subject, body …
▶ sync_contacts   → contact_status: 'matched', recipient_email: 'minsu@example.com'
▶ critique_draft  → quality_score: 4, feedback
▶ send_email      → status: 'simulated_sent'
```

`[simulated_sent] ...` 로그가 `critique_draft` 출력보다 먼저 찍힐 수 있다. 스트림이 노드 실행보다 한 박자 늦게 출력되기 때문이며, 실행 순서가 바뀐 것은 아니다.

## 스스로 설명해 보기

- `state.ts`에서 `quality_score`의 `.min(1).max(5)`를 지우면 어떤 버그를 늦게 발견하게 되는가?
- `iteration_count`는 어느 노드도 반환하지 않았는데 결과에 `0`이 있다. 어디서 왔는가? (힌트: `state.ts`의 `.default`)
- `send_email`이 `state.recipient_email`을 믿지 않고 `null` 검사를 하는 이유는?
- `EmailDraft`를 상태에 통째로 넣지 않고 `subject`, `body`, `deadline`으로 펼친 이유는? (힌트: 체크포인트는 직렬화된다)
- 이름만 있고 주소록에 없는 수신자로 실행하면 지금 그래프는 어떻게 되는가? 2단계에서 무엇이 이를 고치는가?

## 자주 막히는 곳

- **import 경로에 `.js`가 없다는 오류**: `NodeNext` 모듈 해석에서는 `.ts` 파일도 `./email-address.js`처럼 `.js`로 import한다.
- **`import type`을 쓰라는 오류**: `verbatimModuleSyntax` 때문이다. 타입만 가져올 때는 `import type`을 쓴다.
- **`runtime.context`의 타입 오류**: `new StateGraph(VoiceMailState, VoiceMailContext)`처럼 컨텍스트 스키마를 두 번째 인자로 넘겼는지 확인한다.
- **`Uint8Array<ArrayBufferLike>` 호환 오류**: 오디오 스키마를 `z.instanceof(Uint8Array)`로 쓰면 `Buffer`와 타입이 맞지 않는다. 그래서 `z.custom<Uint8Array>(검사 함수)`를 사용한다.
- **`Validation failed for field ...` 오류**: 노드가 `state.ts` 스키마를 어기는 값을 반환했다. 메시지의 필드 이름을 보고 해당 노드를 고친다.
