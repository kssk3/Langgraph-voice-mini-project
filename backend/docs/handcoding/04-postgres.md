# 4단계. PostgreSQL 저장

> 완료 기준: 백엔드를 재시작한 뒤 같은 `thread_id`에서 최종 초안과 이력을 다시 읽는다. 새 실행은 기존 연락처를 읽고 자기 `thread_id`에만 메일 상태를 남긴다.

`MemorySaver`를 `PostgresSaver`로, `InMemoryContactRepository`를 `PgContactRepository`로 바꾼다. 둘 다 **같은 `pg.Pool`**을 쓴다. 체크포인트(실행 이력)와 `contacts`(현재 주소록)는 역할이 다르므로 다른 테이블에 둔다.

## 준비: 테스트 전용 DB

학습용 `voice_mail` DB를 테스트가 지우지 않도록 별도 DB를 하나 만든다(최초 1회). 프로젝트 루트에서 실행한다.

```bash
docker compose exec postgres psql -U voice_mail -d voice_mail -c "CREATE DATABASE voice_mail_test;"
```

## 파일 (타이핑 순서)

### 1. `backend/src/infrastructure/postgres/pg-contact-repository.ts` — 새 파일

**Zod 경계 ⑤: DB 행.** DB도 코드 밖의 입력이다. 행의 *모양*은 `ContactRowsSchema`가, 이메일 형식 같은 *업무 규칙*은 `Contact.create()`가 본다. `UNIQUE (name, email)` + `ON CONFLICT DO NOTHING`으로 같은 등록이 두 번 적용되지 않는다(PLAN: 중복 적용 방지). 이름에는 UNIQUE를 걸지 않는다. 동명이인이 존재할 수 있어야 `needs_review` 경로를 표현할 수 있다.

```ts
import type pg from "pg";
import { z } from "zod";
import type { ContactRepository } from "../../application/ports.js";
import { Contact } from "../../domain/contact.js";
import type { EmailAddress } from "../../domain/email-address.js";

// DB도 코드 밖의 입력이다. 컬럼이 바뀌거나 NULL이 들어오면 여기서 바로 드러난다.
const ContactRowsSchema = z.array(z.object({ name: z.string(), email: z.string() }));

export class PgContactRepository implements ContactRepository {
  constructor(private readonly pool: pg.Pool) {}

  async setup(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS contacts (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (name, email)
      )`);
  }

  async findByName(name: string): Promise<Contact[]> {
    const { rows } = await this.pool.query(
      "SELECT name, email FROM contacts WHERE name = $1 ORDER BY id",
      [name.trim()],
    );
    // 모양은 Zod로, 이메일 형식 같은 업무 규칙은 도메인 객체 생성으로 확인한다.
    return ContactRowsSchema.parse(rows).map((row) => Contact.create(row.name, row.email));
  }

  async add(contact: Contact): Promise<void> {
    // 노드가 재시도돼도 같은 연락처가 두 번 생기지 않는다.
    await this.pool.query(
      "INSERT INTO contacts (name, email) VALUES ($1, $2) ON CONFLICT (name, email) DO NOTHING",
      [contact.name, contact.email.value],
    );
  }

  async changeEmail(contact: Contact, email: EmailAddress): Promise<void> {
    await this.pool.query(
      "UPDATE contacts SET email = $3, updated_at = now() WHERE name = $1 AND email = $2",
      [contact.name, contact.email.value, email.value],
    );
  }
}
```

### 2. `backend/test/stage4-postgres.test.ts` — 새 파일

`startBackend()`를 두 번 호출하고 그 사이에 풀을 닫아 **재시작**을 흉내 낸다. 학습용 DB 대신 `TEST_DATABASE_URL`이 있을 때만 실행된다.

```ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import { ProcessVoiceMail } from "../src/application/process-voice-mail.js";
import { GetVoiceMailHistory } from "../src/application/get-voice-mail-history.js";
import { buildVoiceMailGraph } from "../src/infrastructure/graph/build-graph.js";
import { LangGraphVoiceMailWorkflow } from "../src/infrastructure/graph/langgraph-voice-mail-workflow.js";
import { SimulatedMailSender } from "../src/infrastructure/memory/simulated-mail-sender.js";
import { PgContactRepository } from "../src/infrastructure/postgres/pg-contact-repository.js";
import { FixedTranscriber, SAMPLE_AUDIO, ScriptedMailWriter } from "./fakes.js";

// 학습용 DB를 건드리지 않도록 별도 테스트 DB 주소가 있을 때만 실행한다.
const DATABASE_URL = process.env.TEST_DATABASE_URL;

// "백엔드 프로세스 하나"를 흉내 낸다: 풀 하나를 체크포인터와 주소록이 함께 쓴다.
async function startBackend(writer: ScriptedMailWriter) {
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  const checkpointer = new PostgresSaver(pool);
  await checkpointer.setup(); // 그래프 컴파일 전에 체크포인트 테이블을 만든다.
  const contacts = new PgContactRepository(pool);
  await contacts.setup();
  const graph = buildVoiceMailGraph(
    {
      transcriber: new FixedTranscriber(),
      writer,
      contacts,
      sender: new SimulatedMailSender(() => {}),
    },
    checkpointer,
  );
  const workflow = new LangGraphVoiceMailWorkflow(graph);
  return {
    process: new ProcessVoiceMail(workflow),
    history: new GetVoiceMailHistory(workflow),
    stop: () => pool.end(),
  };
}

const facts = (mentionedEmail: string | null) => ({
  recipientName: "박지영",
  mentionedEmail,
  emailChangeRequested: false,
  purpose: "보고서 요청",
  deadline: "금요일 오전",
});

test(
  "재시작 후 같은 thread_id의 이력을 읽고, 새 실행은 저장된 연락처를 쓴다",
  { skip: DATABASE_URL ? false : "TEST_DATABASE_URL 없음" },
  async () => {
    const reset = new pg.Pool({ connectionString: DATABASE_URL });
    await reset.query("DROP TABLE IF EXISTS contacts"); // 주소록만 비운다. 체크포인트는 UUID로 분리된다.
    await reset.end();
    const [threadA, threadB] = [randomUUID(), randomUUID()]; // 다시 실행해도 ID가 겹치지 않는다.
    const first = await startBackend(new ScriptedMailWriter([2, 4], facts("jiyoung@example.com")));
    const created = await first.process.execute({ threadId: threadA, audio: SAMPLE_AUDIO });
    assert.equal(created.contact_status, "created");
    assert.equal(created.status, "simulated_sent");
    await first.stop(); // 백엔드 종료

    const second = await startBackend(new ScriptedMailWriter([4], facts(null)));
    const old = await second.history.execute(threadA);
    assert.equal(old?.latest.subject, created.subject);
    assert.equal(old?.latest.iteration_count, 1);
    assert.ok((old?.checkpoints.length ?? 0) > 0);

    const reused = await second.process.execute({ threadId: threadB, audio: SAMPLE_AUDIO });
    assert.equal(reused.contact_status, "matched");
    assert.equal(reused.recipient_email, "jiyoung@example.com");

    const again = await second.history.execute(threadA);
    assert.equal(again?.latest.iteration_count, 1); // 새 실행이 옛 스레드를 건드리지 않았다.
    await second.stop();
  },
);
```

## 확인하기

```bash
TEST_DATABASE_URL=postgresql://voice_mail:voice_mail_local@127.0.0.1:5433/voice_mail_test npm test -w backend
```

`TEST_DATABASE_URL` 없이 `npm test`를 돌리면 이 테스트는 `skipped`로 표시된다. 테이블도 직접 들여다보자.

```bash
docker compose exec postgres psql -U voice_mail -d voice_mail_test -c "\dt"
```

```bash
docker compose exec postgres psql -U voice_mail -d voice_mail_test -c "SELECT name, email, updated_at FROM contacts;"
```

`checkpoints`, `checkpoint_writes`, `checkpoint_blobs`, `checkpoint_migrations`(PostgresSaver가 만든 것)와 `contacts`(직접 만든 것)가 보인다.

## 스스로 설명해 보기

- `checkpointer.setup()`을 그래프 컴파일 **전에** 호출하는 이유는? 빼면 첫 실행에서 무슨 오류가 날까?
- 메일이 `needs_review`로 끝나도 `contacts`에 새 연락처가 남을 수 있다. PLAN은 이를 어떻게 설명하는가? 체크포인트 이력과 무엇이 다른가?
- `contacts`에 `UNIQUE (name)`을 걸면 어떤 시나리오를 표현할 수 없게 되는가?
- 같은 풀을 공유할 때 `pool.end()`를 두 번 호출하면 어떻게 되는가?

## 자주 막히는 곳

- **`ECONNREFUSED 127.0.0.1:5433`**: `docker compose up -d --wait postgres`를 먼저 실행한다.
- **테스트를 두 번 돌리면 409/중복 오류**: `thread_id`를 고정 문자열로 썼다. 테스트는 `randomUUID()`를 쓴다.
- **`relation "contacts" does not exist`**: `contacts.setup()`을 호출하지 않았다.
