import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { ProcessVoiceMail } from "../src/application/process-voice-mail.js";
import { GetVoiceMailHistory } from "../src/application/get-voice-mail-history.js";
import {
    DuplicateThreadError,
    InvalidCommandError,
} from "../src/application/errors.js";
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
            contacts: new InMemoryContactRepository([
                Contact.create("김민수", "minsu@example.com"),
            ]),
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

        const summary = await process.execute({
            threadId: randomUUID(),
            audio: SAMPLE_AUDIO,
        });

        assert.equal(summary.iteration_count, c.refinements);
        assert.equal(summary.status, c.status);
        assert.equal(summary.quality_score, c.scores.at(-1));
        assert.equal(sender.sent.length, c.sent);
        assert.equal(summary.deadline, "12월 7일 오후 3시"); // 보완해도 기한은 유지된다.
    });
}

test("thread_id 별로 최신 상태와 체크포인트 이력을 읽는다", async () => {
    const { process, history } = setup([2, 4, 2, 3, 3]);
    const [threadA, threadB] = [randomUUID(), randomUUID()];
    await process.execute({ threadId: threadA, audio: SAMPLE_AUDIO });
    await process.execute({ threadId: threadB, audio: SAMPLE_AUDIO });

    const a = await history.execute(threadA);
    const b = await history.execute(threadB);

    assert.equal(a?.latest.status, "simulated_sent");
    assert.equal(b?.latest.status, "needs_review");
    assert.equal(a?.completed, true);

    // 최신순: 첫 항목은 끝난 상태, 마지막 항목은 입력 직전의 빈 체크포인트
    assert.deepEqual(a?.checkpoints[0]?.next, []);
    assert.ok((b?.checkpoints.length ?? 0) > (a?.checkpoints.length ?? 0));
    assert.equal(await history.execute(randomUUID()), null);
});

test("같은 thread_id를 다시 쓰면 DuplicateThreadError", async () => {
    const { process } = setup([4, 4]);
    const threadId = randomUUID();
    await process.execute({ threadId, audio: SAMPLE_AUDIO });
    await assert.rejects(
        process.execute({ threadId, audio: SAMPLE_AUDIO }),
        DuplicateThreadError,
    );
});

test("Zod 검증: 잘못된 명령은 그래프를 부르기 전에 InvalidCommandError", async () => {
    const { process, history, writer } = setup([4]);

    await assert.rejects(
        process.execute({ threadId: "not-a-uuid", audio: SAMPLE_AUDIO }),
        (error: unknown) =>
            error instanceof InvalidCommandError &&
            "threadId" in error.fieldErrors,
    );

    await assert.rejects(
        process.execute({
            threadId: randomUUID(),
            audio: {
                data: new Uint8Array(),
                format: "wav",
            },
        }),
        InvalidCommandError,
    );

    await assert.rejects(history.execute("../etc/passwd"), InvalidCommandError);
    assert.equal(writer.critiqueCalls, 0);
});
