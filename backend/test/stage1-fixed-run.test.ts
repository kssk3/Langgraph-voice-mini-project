import assert from "node:assert/strict";
import { test } from "node:test";
import { Contact } from "../src/domain/contact.js";
import { buildVoiceMailGraph } from "../src/infrastructure/graph/build-graph.js";
import { InMemoryContactRepository } from "../src/infrastructure/memory/in-memory-contact-repository.js";
import { SimulatedMailSender } from "../src/infrastructure/memory/simulated-mail-sender.js";
import { FixedTranscriber, SAMPLE_AUDIO, ScriptedMailWriter } from "./fakes.js";

test("고정 데이터 한 건: 기존 연락처, 점수 4, 보완 0회, 모의 발송 1건", async () => {
    const contacts = new InMemoryContactRepository([
        Contact.create("김민수", "minsu@example.com"),
    ]);
    const sender = new SimulatedMailSender(() => {});
    const graph = buildVoiceMailGraph({
        transcriber: new FixedTranscriber(),
        writer: new ScriptedMailWriter([4]),
        contacts,
        sender,
    });

    const result = await graph.invoke(
        {},
        { context: { threadId: "t-1", audio: SAMPLE_AUDIO } },
    );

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
            {
                context: {
                    threadId: "t-0",
                    audio: { data: new Uint8Array(), format: "wav" },
                },
            },
        ),
    );
    assert.equal(writer.critiqueCalls, 0);
});

test("이메일을 모르는 새 수신자는 검수 없이 검토 보류된다", async () => {
    const writer = new ScriptedMailWriter([4]);
    const sender = new SimulatedMailSender(() => {});
    const graph = buildVoiceMailGraph({
        transcriber: new FixedTranscriber(),
        writer,
        contacts: new InMemoryContactRepository(),
        sender,
    });

    const result = await graph.invoke(
        {},
        { context: { threadId: "t-2", audio: SAMPLE_AUDIO } },
    );

    assert.equal(result.status, "needs_review");
    assert.equal(result.contact_status, "unresolved");
    assert.equal(writer.critiqueCalls, 0);
    assert.equal(sender.sent.length, 0);
});
