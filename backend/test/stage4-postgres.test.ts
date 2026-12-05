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

// 백엔드 프로세스 하나를 흉내 낸다: 풀 하나를 체크포인터와 주소록이 함께 쓴다.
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
        const first = await startBackend(
            new ScriptedMailWriter([2, 4], facts("jiyoung@example.com")),
        );
        const created = await first.process.execute({
            threadId: threadA,
            audio: SAMPLE_AUDIO,
        });
        assert.equal(created.contact_status, "created");
        assert.equal(created.status, "simulated_sent");
        await first.stop(); // 백엔드 종료

        const second = await startBackend(
            new ScriptedMailWriter([4], facts(null)),
        );
        const old = await second.history.execute(threadA);
        assert.equal(old?.latest.subject, created.subject);
        assert.equal(old?.latest.iteration_count, 1);
        assert.ok((old?.checkpoints.length ?? 0) > 0);

        const reused = await second.process.execute({
            threadId: threadB,
            audio: SAMPLE_AUDIO,
        });
        assert.equal(reused.contact_status, "matched");
        assert.equal(reused.recipient_email, "jiyoung@example.com");

        const again = await second.history.execute(threadA);
        assert.equal(again?.latest.iteration_count, 1); // 새 실행이 옛 스레드를 건드리지 않았다.
        await second.stop();
    },
);
