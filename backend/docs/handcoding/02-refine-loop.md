# 2단계. 보완 루프

> 완료 기준: `2 → 4`는 보완 1회, `2 → 3 → 4`는 2회 후 각각 모의 발송한다. `2 → 3 → 3`은 보완 2회 후 검토 보류를 기록한다. `configurable.thread_id`별로 결과와 이력을 읽는다.

```mermaid
flowchart TD
    S([START]) --> A[process_audio] --> C[sync_contacts]
    C -->|수신자 확정| Q[critique_draft]
    C -->|미확정| H[hold_for_review]
    Q -->|4점 이상| M[send_email]
    Q -->|3점 이하, 보완 2회 미만| R[refine_draft]
    R --> Q
    Q -->|3점 이하, 보완 2회| H
    M --> E([END])
    H --> E
```

## 이 단계에서 익히는 것

- **조건부 엣지**: 라우터 함수가 다음 노드 이름을 고른다. 분기 *규칙*은 `review-policy.ts`, 분기 *연결*은 `build-graph.ts`에 둔다.
- **체크포인터와 `thread_id`**: `MemorySaver`를 붙이면 슈퍼스텝마다 상태가 저장되고 `thread_id`로 구분된다.
- **이력 조회**: `getState`(최신)와 `getStateHistory`(최신순 전체).
- **유스케이스**: HTTP나 LangGraph를 모르는 `ProcessVoiceMail`, `GetVoiceMailHistory`.
- **Zod 경계 ③**: 명령을 `safeParse`하고 실패를 `InvalidCommandError`로 바꾼다.

## 파일 (타이핑 순서)

### 1. `backend/src/application/review-policy.ts` — 새 파일

명세 §3의 분기 규칙을 그래프 밖 순수 함수로 꺼낸다. '최대 보완 2회'는 실행 순서를 정하는 정책이라 PLAN에 따라 application 계층에 둔다. 기본안: 2회 보완 후에도 3점 이하면 발송하지 않고 `needs_review`.

```ts
import type { DraftReview } from "../domain/draft-review.js";

export const MAX_REFINEMENTS = 2;

export type NextStep = "send" | "refine" | "needs_review";

// 명세 §3의 분기를 한 곳에 모은다. 기본안: 2회 보완 후에도 미달이면 발송하지 않는다.
export function decideNextStep(review: DraftReview, iterationCount: number): NextStep {
  if (review.passes()) return "send";
  if (iterationCount < MAX_REFINEMENTS) return "refine";
  return "needs_review";
}
```

### 2. `backend/src/infrastructure/graph/nodes.ts` — 전체 교체

`refine_draft`(보완 + `iteration_count` 1 증가)와 `hold_for_review`(검토 보류) 노드를 추가한다. 보완은 `draft.revise()`를 거치므로 기한이 보존된다.

```ts
import type { Runtime } from "@langchain/langgraph";
import { DraftReview } from "../../domain/draft-review.js";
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

    async refine_draft(state: VoiceMailValues): Promise<VoiceMailUpdate> {
      if (state.quality_score === null) throw new Error("검수 결과가 아직 없다");
      const review = DraftReview.create(state.quality_score, state.feedback ?? "");
      const revised = await deps.writer.refine(requireTranscript(state), draftFrom(state), review);
      return {
        subject: revised.subject,
        body: revised.body,
        iteration_count: state.iteration_count + 1,
      };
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

    async hold_for_review(state: VoiceMailValues): Promise<VoiceMailUpdate> {
      return {
        status: "needs_review",
        review_reason: state.review_reason ?? "보완 2회 후에도 품질 기준(4점)에 도달하지 못했다",
      };
    },
  };
}
```

### 3. `backend/src/infrastructure/graph/build-graph.ts` — 전체 교체

`addConditionalEdges(출발, 라우터, [갈 수 있는 노드들])`. 라우터는 **다음 노드 이름을 돌려주는 함수**다. 세 번째 인자로 목적지 목록을 주면 그래프 시각화와 타입 검사가 정확해진다. `refine_draft → critique_draft` 엣지가 루프를 만든다.

```ts
import { END, START, StateGraph, type BaseCheckpointSaver } from "@langchain/langgraph";
import { DraftReview } from "../../domain/draft-review.js";
import { decideNextStep } from "../../application/review-policy.js";
import { createNodes, type VoiceMailDeps } from "./nodes.js";
import { VoiceMailContext, VoiceMailState, type VoiceMailValues } from "./state.js";

function afterContacts(state: VoiceMailValues) {
  return state.recipient_email === null ? "hold_for_review" : "critique_draft";
}

function afterCritique(state: VoiceMailValues) {
  if (state.quality_score === null) throw new Error("검수 점수가 없다");
  const review = DraftReview.create(state.quality_score, state.feedback ?? "");
  const step = decideNextStep(review, state.iteration_count);
  if (step === "send") return "send_email";
  if (step === "refine") return "refine_draft";
  return "hold_for_review";
}

export function buildVoiceMailGraph(deps: VoiceMailDeps, checkpointer?: BaseCheckpointSaver) {
  const nodes = createNodes(deps);
  return new StateGraph(VoiceMailState, VoiceMailContext)
    .addNode("process_audio", nodes.process_audio)
    .addNode("sync_contacts", nodes.sync_contacts)
    .addNode("critique_draft", nodes.critique_draft)
    .addNode("refine_draft", nodes.refine_draft)
    .addNode("send_email", nodes.send_email)
    .addNode("hold_for_review", nodes.hold_for_review)
    .addEdge(START, "process_audio")
    .addEdge("process_audio", "sync_contacts")
    .addConditionalEdges("sync_contacts", afterContacts, ["critique_draft", "hold_for_review"])
    .addConditionalEdges("critique_draft", afterCritique, [
      "send_email",
      "refine_draft",
      "hold_for_review",
    ])
    .addEdge("refine_draft", "critique_draft")
    .addEdge("send_email", END)
    .addEdge("hold_for_review", END)
    .compile({ checkpointer });
}

export type VoiceMailGraph = ReturnType<typeof buildVoiceMailGraph>;
```

### 4. `backend/src/application/voice-mail-summary.ts` — 새 파일

API·화면이 읽을 요약 타입이다. 그래프 내부 상태를 그대로 노출하지 않고 경계에서 변환한다.

```ts
import type { ContactStatus } from "./sync-recipient.js";

export type VoiceMailStatus = "processing" | "simulated_sent" | "needs_review";

// API·화면이 읽는 요약. 그래프 상태 이름(snake_case)과 HTTP 응답 이름을 맞춘다.
export interface VoiceMailSummary {
  thread_id: string;
  status: VoiceMailStatus;
  transcript: string | null;
  recipient_name: string | null;
  recipient_email: string | null;
  subject: string | null;
  body: string | null;
  deadline: string | null;
  quality_score: number | null;
  feedback: string | null;
  iteration_count: number;
  contact_status: ContactStatus | null;
  review_reason: string | null;
}

export interface CheckpointSummary {
  checkpoint_id: string | null;
  created_at: string | null;
  step: number | null;
  next: string[];
  quality_score: number | null;
  iteration_count: number;
  subject: string | null;
  body: string | null;
}

export interface VoiceMailHistory {
  latest: VoiceMailSummary;
  completed: boolean;
  checkpoints: CheckpointSummary[];
}
```

### 5. `backend/src/application/ports.ts` — 기존 파일에 추가

유스케이스가 LangGraph를 직접 모르도록 '워크플로 실행·이력' 능력도 포트로 정의한다.

```ts
// 파일 맨 위 import 묶음에 추가
import type { VoiceMailHistory, VoiceMailSummary } from "./voice-mail-summary.js";

// 파일 맨 아래에 추가
export interface VoiceMailWorkflow {
  run(threadId: string, audio: AudioInput): Promise<VoiceMailSummary>;
  exists(threadId: string): Promise<boolean>;
  history(threadId: string): Promise<VoiceMailHistory | null>;
}
```

### 6. `backend/src/application/schemas.ts` — 기존 파일에 추가

**Zod 경계 ③: 유스케이스 명령.** `thread_id`는 UUID여야 한다는 규칙을 HTTP가 아니라 application에 둔다. 나중에 MCP 서버가 같은 유스케이스를 불러도 같은 규칙을 통과한다.

```ts
export const ThreadIdSchema = z.uuid({ message: "thread_id는 UUID여야 한다" });

export const ProcessVoiceMailCommandSchema = z.object({
  threadId: ThreadIdSchema,
  audio: AudioInputSchema,
});

export type ProcessVoiceMailCommand = z.infer<typeof ProcessVoiceMailCommandSchema>;
```

### 7. `backend/src/application/errors.ts` — 새 파일

같은 `thread_id` 재사용은 409, 명령 검증 실패는 400으로 이어질 애플리케이션 오류다. `InvalidCommandError`는 Zod의 `fieldErrors`를 담아 어떤 필드가 왜 틀렸는지 클라이언트까지 전달한다.

```ts
export class DuplicateThreadError extends Error {
  constructor(readonly threadId: string) {
    super(`이미 사용한 thread_id: ${threadId}`);
    this.name = "DuplicateThreadError";
  }
}

// 유스케이스 입력이 규칙을 어겼다. fieldErrors는 HTTP 400 응답에 그대로 싣는다.
export class InvalidCommandError extends Error {
  constructor(
    message: string,
    readonly fieldErrors: Record<string, string[] | undefined>,
  ) {
    super(message);
    this.name = "InvalidCommandError";
  }
}
```

### 8. `backend/src/application/process-voice-mail.ts` — 새 파일

처리 유스케이스. 첫 줄에서 `safeParse`로 명령을 검증한다. 타입이 맞아도 런타임 값은 다를 수 있기 때문이다. `parse`(예외)가 아니라 `safeParse`(결과 객체)를 쓰는 이유는 ZodError를 그대로 흘리지 않고 **애플리케이션 오류로 바꿔** 던지기 위해서다. `inFlight`는 같은 프로세스에서 동시에 들어온 같은 ID를, `exists()`는 재시작 이후의 재사용을 막는다.

```ts
import { z } from "zod";
import { DuplicateThreadError, InvalidCommandError } from "./errors.js";
import type { VoiceMailWorkflow } from "./ports.js";
import { ProcessVoiceMailCommandSchema, type ProcessVoiceMailCommand } from "./schemas.js";
import type { VoiceMailSummary } from "./voice-mail-summary.js";

export class ProcessVoiceMail {
  // 한 프로세스 안에서 처리 중인 ID. 재시작 후에는 저장된 이력(exists)으로 판단한다.
  private readonly inFlight = new Set<string>();

  constructor(private readonly workflow: VoiceMailWorkflow) {}

  async execute(command: ProcessVoiceMailCommand): Promise<VoiceMailSummary> {
    // 타입이 맞아도 런타임 값은 다를 수 있다(JS 호출자, 향후 MCP). 그래프를 부르기 전에 검사한다.
    const parsed = ProcessVoiceMailCommandSchema.safeParse(command);
    if (!parsed.success) {
      throw new InvalidCommandError(
        "처리 요청이 올바르지 않다",
        z.flattenError(parsed.error).fieldErrors,
      );
    }
    const { threadId, audio } = parsed.data;

    if (this.inFlight.has(threadId)) throw new DuplicateThreadError(threadId);
    this.inFlight.add(threadId);
    try {
      if (await this.workflow.exists(threadId)) throw new DuplicateThreadError(threadId);
      return await this.workflow.run(threadId, audio);
    } finally {
      this.inFlight.delete(threadId);
    }
  }
}
```

### 9. `backend/src/application/get-voice-mail-history.ts` — 새 파일

이력 조회 유스케이스. `thread_id` 형식을 검증한 뒤 워크플로에 위임한다. ⚠️ `async`를 빼면 검증 실패가 거부된 Promise가 아니라 **동기 예외**로 튀어나와 `assert.rejects`가 잡지 못한다(실제로 겪은 실패).

```ts
import { z } from "zod";
import { InvalidCommandError } from "./errors.js";
import type { VoiceMailWorkflow } from "./ports.js";
import { ThreadIdSchema } from "./schemas.js";
import type { VoiceMailHistory } from "./voice-mail-summary.js";

export class GetVoiceMailHistory {
  constructor(private readonly workflow: VoiceMailWorkflow) {}

  // async로 선언해야 검증 실패도 throw가 아니라 거부된 Promise로 전달된다.
  async execute(threadId: string): Promise<VoiceMailHistory | null> {
    const parsed = ThreadIdSchema.safeParse(threadId);
    if (!parsed.success) {
      throw new InvalidCommandError("thread_id가 올바르지 않다", {
        threadId: z.flattenError(parsed.error).formErrors,
      });
    }
    return this.workflow.history(parsed.data);
  }
}
```

### 10. `backend/src/infrastructure/graph/langgraph-voice-mail-workflow.ts` — 새 파일

`configurable.thread_id`가 체크포인트를 나누는 키다. `getState`는 최신 스냅샷, `getStateHistory`는 **최신순** 비동기 이터러블이라 `for await`로 읽는다. 저장된 적 없는 스레드는 `createdAt`이 없으므로 이를 '없음'으로 판단한다.

```ts
import type { StateSnapshot } from "@langchain/langgraph";
import type { AudioInput, VoiceMailWorkflow } from "../../application/ports.js";
import type {
  CheckpointSummary,
  VoiceMailHistory,
  VoiceMailSummary,
} from "../../application/voice-mail-summary.js";
import type { VoiceMailGraph } from "./build-graph.js";
import type { VoiceMailValues } from "./state.js";

const configFor = (threadId: string) => ({ configurable: { thread_id: threadId } });

function toSummary(threadId: string, values: Partial<VoiceMailValues>): VoiceMailSummary {
  return {
    thread_id: threadId,
    status: values.status ?? "processing",
    transcript: values.transcript ?? null,
    recipient_name: values.recipient_name ?? null,
    recipient_email: values.recipient_email ?? null,
    subject: values.subject ?? null,
    body: values.body ?? null,
    deadline: values.deadline ?? null,
    quality_score: values.quality_score ?? null,
    feedback: values.feedback ?? null,
    iteration_count: values.iteration_count ?? 0,
    contact_status: values.contact_status ?? null,
    review_reason: values.review_reason ?? null,
  };
}

function toCheckpoint(snapshot: StateSnapshot): CheckpointSummary {
  const values = snapshot.values as Partial<VoiceMailValues>;
  const checkpointId = snapshot.config.configurable?.checkpoint_id;
  return {
    checkpoint_id: typeof checkpointId === "string" ? checkpointId : null,
    created_at: snapshot.createdAt ?? null,
    step: snapshot.metadata?.step ?? null,
    next: [...snapshot.next],
    quality_score: values.quality_score ?? null,
    iteration_count: values.iteration_count ?? 0,
    subject: values.subject ?? null,
    body: values.body ?? null,
  };
}

export class LangGraphVoiceMailWorkflow implements VoiceMailWorkflow {
  constructor(private readonly graph: VoiceMailGraph) {}

  async run(threadId: string, audio: AudioInput): Promise<VoiceMailSummary> {
    const values = await this.graph.invoke(
      {},
      { ...configFor(threadId), context: { threadId, audio } },
    );
    return toSummary(threadId, values);
  }

  async exists(threadId: string): Promise<boolean> {
    const snapshot = await this.graph.getState(configFor(threadId));
    return snapshot.createdAt !== undefined;
  }

  async history(threadId: string): Promise<VoiceMailHistory | null> {
    const latest = await this.graph.getState(configFor(threadId));
    if (latest.createdAt === undefined) return null;

    const checkpoints: CheckpointSummary[] = [];
    for await (const snapshot of this.graph.getStateHistory(configFor(threadId))) {
      checkpoints.push(toCheckpoint(snapshot)); // 최신 체크포인트가 먼저 나온다.
    }
    const summary = toSummary(threadId, latest.values as Partial<VoiceMailValues>);
    return {
      latest: summary,
      completed: latest.next.length === 0 && summary.status !== "processing",
      checkpoints,
    };
  }
}
```

### 11. `backend/test/stage1-fixed-run.test.ts` — 기존 파일에 추가

1단계 파일 맨 아래에 추가한다. 직선 그래프에서는 실패했을 경로가 이제 `hold_for_review`로 간다.

```ts
test("이메일을 모르는 새 수신자는 검수 없이 검토 보류된다", async () => {
  const writer = new ScriptedMailWriter([4]);
  const sender = new SimulatedMailSender(() => {});
  const graph = buildVoiceMailGraph({
    transcriber: new FixedTranscriber(),
    writer,
    contacts: new InMemoryContactRepository(),
    sender,
  });

  const result = await graph.invoke({}, { context: { threadId: "t-2", audio: SAMPLE_AUDIO } });

  assert.equal(result.status, "needs_review");
  assert.equal(result.contact_status, "unresolved");
  assert.equal(writer.critiqueCalls, 0);
  assert.equal(sender.sent.length, 0);
});
```

### 12. `backend/test/stage2-refine-loop.test.ts` — 새 파일

로드맵 2단계의 세 경로(`2→4`, `2→3→4`, `2→3→3`)와 thread별 이력을 한 파일에서 확인한다. 이제 `thread_id`가 UUID여야 하므로 `randomUUID()`를 쓴다. 마지막 테스트는 잘못된 명령이 **그래프를 부르기 전에** 막히는지(`critiqueCalls === 0`) 확인한다.

```ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { ProcessVoiceMail } from "../src/application/process-voice-mail.js";
import { GetVoiceMailHistory } from "../src/application/get-voice-mail-history.js";
import { DuplicateThreadError, InvalidCommandError } from "../src/application/errors.js";
import { Contact } from "../src/domain/contact.js";
import { buildVoiceMailGraph } from "../src/infrastructure/graph/build-graph.js";
import { LangGraphVoiceMailWorkflow } from "../src/infrastructure/graph/langgraph-voice-mail-workflow.js";
import { InMemoryContactRepository } from "../src/infrastructure/memory/in-memory-contact-repository.js";
import { SimulatedMailSender } from "../src/infrastructure/memory/simulated-mail-sender.js";
import { FixedTranscriber, SAMPLE_AUDIO, ScriptedMailWriter } from "./fakes.js";

function setup(scores: number[]) {
  const sender = new SimulatedMailSender(() => {});
  const writer = new ScriptedMailWriter(scores);
  const graph = buildVoiceMailGraph(
    {
      transcriber: new FixedTranscriber(),
      writer,
      contacts: new InMemoryContactRepository([Contact.create("김민수", "minsu@example.com")]),
      sender,
    },
    new MemorySaver(),
  );
  const workflow = new LangGraphVoiceMailWorkflow(graph);
  return {
    sender,
    writer,
    process: new ProcessVoiceMail(workflow),
    history: new GetVoiceMailHistory(workflow),
  };
}

const cases = [
  { scores: [2, 4], refinements: 1, status: "simulated_sent", sent: 1 },
  { scores: [2, 3, 4], refinements: 2, status: "simulated_sent", sent: 1 },
  { scores: [2, 3, 3], refinements: 2, status: "needs_review", sent: 0 },
] as const;

for (const c of cases) {
  test(`점수 ${c.scores.join(" → ")}: 보완 ${c.refinements}회, ${c.status}`, async () => {
    const { sender, process } = setup([...c.scores]);

    const summary = await process.execute({ threadId: randomUUID(), audio: SAMPLE_AUDIO });

    assert.equal(summary.iteration_count, c.refinements);
    assert.equal(summary.status, c.status);
    assert.equal(summary.quality_score, c.scores.at(-1));
    assert.equal(sender.sent.length, c.sent);
    assert.equal(summary.deadline, "12월 7일 오후 3시"); // 보완해도 기한은 유지된다.
  });
}

test("thread_id별로 최신 상태와 체크포인트 이력을 읽는다", async () => {
  const { process, history } = setup([2, 4, 2, 3, 3]);
  const [threadA, threadB] = [randomUUID(), randomUUID()];
  await process.execute({ threadId: threadA, audio: SAMPLE_AUDIO });
  await process.execute({ threadId: threadB, audio: SAMPLE_AUDIO });

  const a = await history.execute(threadA);
  const b = await history.execute(threadB);

  assert.equal(a?.latest.status, "simulated_sent");
  assert.equal(b?.latest.status, "needs_review");
  assert.equal(a?.completed, true);
  // 최신순: 첫 항목은 끝난 상태, 마지막 항목은 입력 직전의 빈 체크포인트다.
  assert.deepEqual(a?.checkpoints[0]?.next, []);
  assert.ok((b?.checkpoints.length ?? 0) > (a?.checkpoints.length ?? 0));
  assert.equal(await history.execute(randomUUID()), null);
});

test("같은 thread_id를 다시 쓰면 DuplicateThreadError", async () => {
  const { process } = setup([4, 4]);
  const threadId = randomUUID();
  await process.execute({ threadId, audio: SAMPLE_AUDIO });
  await assert.rejects(process.execute({ threadId, audio: SAMPLE_AUDIO }), DuplicateThreadError);
});

test("Zod 검증: 잘못된 명령은 그래프를 부르기 전에 InvalidCommandError", async () => {
  const { process, history, writer } = setup([4]);

  await assert.rejects(
    process.execute({ threadId: "not-a-uuid", audio: SAMPLE_AUDIO }),
    (error: unknown) => error instanceof InvalidCommandError && "threadId" in error.fieldErrors,
  );
  await assert.rejects(
    process.execute({ threadId: randomUUID(), audio: { data: new Uint8Array(), format: "wav" } }),
    InvalidCommandError,
  );
  await assert.rejects(history.execute("../etc/passwd"), InvalidCommandError);
  assert.equal(writer.critiqueCalls, 0);
});
```

## 확인하기

```bash
npm test -w backend
```

```bash
cd backend && npx tsx scripts/run-fixed.ts 2,3,3
```

`2,3,3`이면 `critique_draft`가 세 번, `refine_draft`가 두 번 나오고 `hold_for_review`로 끝나야 한다. `2,4`나 `2,3,4`로도 실행해 보자.

## 스스로 설명해 보기

- `afterCritique`가 `iteration_count < 2`일 때만 보완으로 보낸다. `iteration_count`를 올리는 곳이 `critique_draft`가 아니라 `refine_draft`인 이유는?
- 체크포인트 이력의 맨 마지막(가장 오래된) 항목은 `next: ['__start__']`이다. 실행 한 건에 체크포인트가 몇 개 생기는지, `2→4`와 `2→3→3`에서 각각 세어 보자.
- `thread_id` UUID 검사를 HTTP 계층이 아니라 유스케이스에 둔 이유는? (PLAN의 MCP 서버를 떠올려 보자)
- `ProcessVoiceMail`의 `inFlight`와 `exists()`는 각각 어떤 상황의 중복을 막는가?
- 명세 §3의 분기식을 그대로 재현해 2회 보완 후 무조건 발송하려면 어느 파일의 어느 줄을 바꾸면 되는가? 그 경우 테스트의 기대값은 어떻게 바뀌는가?

## 자주 막히는 곳

- **`addConditionalEdges`의 반환 타입 오류**: 라우터가 돌려주는 문자열은 세 번째 인자 배열에 있는 노드 이름이어야 한다.
- **`getState`가 빈 상태를 돌려줌**: 체크포인터 없이 컴파일했거나 `configurable.thread_id`를 빠뜨렸다.
- **무한 루프 / `GraphRecursionError`**: `refine_draft`가 `iteration_count`를 올리지 않으면 라우터가 계속 보완으로 보낸다.
