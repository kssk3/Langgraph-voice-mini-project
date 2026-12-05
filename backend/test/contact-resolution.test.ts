import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { z } from "zod";
import { ProcessVoiceMail } from "../src/application/process-voice-mail.js";
import type { MailFacts } from "../src/application/ports.js";
import { syncRecipient } from "../src/application/sync-recipient.js";
import { Contact } from "../src/domain/contact.js";
import { EmailAddress } from "../src/domain/email-address.js";
import { buildVoiceMailGraph } from "../src/infrastructure/graph/build-graph.js";
import { LangGraphVoiceMailWorkflow } from "../src/infrastructure/graph/langgraph-voice-mail-workflow.js";
import { InMemoryContactRepository } from "../src/infrastructure/memory/in-memory-contact-repository.js";
import { SimulatedMailSender } from "../src/infrastructure/memory/simulated-mail-sender.js";
import { FixedTranscriber, SAMPLE_AUDIO, ScriptedMailWriter } from "./fakes.js";

// 주소록 분기의 계약: 상태(status)와 주소록에 남은 결과만 확인한다.
// reason 문구는 바뀔 수 있으므로 단언하지 않는다.
const facts = (overrides: Partial<MailFacts> = {}): MailFacts => ({
    recipientName: "김민수",
    mentionedEmail: null,
    emailChangeRequested: false,
    purpose: "회의 안건 송부 요청",
    deadline: "12월 7일 오후 3시",
    ...overrides,
});

// 주소록의 최종 내용을 비교하기 쉬운 문자열 목록으로 바꾼다.
const snapshot = (repo: InMemoryContactRepository) =>
    repo.all().map((contact) => `${contact.name}:${contact.email.value}`);

test("언급한 주소가 저장된 주소와 같으면(대소문자·공백 무시) matched, 주소록은 그대로", async () => {
    const repo = new InMemoryContactRepository([
        Contact.create("김민수", "minsu@example.com"),
    ]);

    const result = await syncRecipient(
        repo,
        facts({ mentionedEmail: " MinSu@Example.com " }),
    );

    assert.equal(result.status, "matched");
    assert.equal(result.email, "minsu@example.com");
    assert.deepEqual(snapshot(repo), ["김민수:minsu@example.com"]);
});

test("새 수신자와 명시된 주소는 created로 등록되고, 다음 실행은 이름만으로 matched", async () => {
    const repo = new InMemoryContactRepository();

    const first = await syncRecipient(
        repo,
        facts({ recipientName: "박지영", mentionedEmail: "jiyoung@example.com" }),
    );
    assert.equal(first.status, "created");
    assert.equal(first.email, "jiyoung@example.com");

    const second = await syncRecipient(
        repo,
        facts({ recipientName: "박지영" }),
    );
    assert.equal(second.status, "matched");
    assert.equal(second.email, "jiyoung@example.com");
    assert.deepEqual(snapshot(repo), ["박지영:jiyoung@example.com"]);
});

test("명시적 변경 요청이 있으면 updated로 주소를 바꾼다", async () => {
    const repo = new InMemoryContactRepository([
        Contact.create("김민수", "old@example.com"),
    ]);

    const result = await syncRecipient(
        repo,
        facts({ mentionedEmail: "new@example.com", emailChangeRequested: true }),
    );

    assert.equal(result.status, "updated");
    assert.equal(result.email, "new@example.com");
    assert.deepEqual(snapshot(repo), ["김민수:new@example.com"]);

    // 바뀐 주소가 이후 조회에도 쓰인다.
    const next = await syncRecipient(repo, facts());
    assert.equal(next.status, "matched");
    assert.equal(next.email, "new@example.com");
});

test("변경 요청 없이 다른 주소가 나오면 unresolved이고 주소록을 바꾸지 않는다", async () => {
    const repo = new InMemoryContactRepository([
        Contact.create("김민수", "minsu@example.com"),
    ]);

    const result = await syncRecipient(
        repo,
        facts({ mentionedEmail: "other@example.com" }),
    );

    assert.equal(result.status, "unresolved");
    assert.equal(result.email, null);
    assert.deepEqual(snapshot(repo), ["김민수:minsu@example.com"]);
});

test("동명이인은 unresolved이고, 새 주소가 나와도 세 번째 연락처를 만들지 않는다", async () => {
    const original = [
        Contact.create("김민수", "minsu1@example.com"),
        Contact.create("김민수", "minsu2@example.com"),
    ];
    const repo = new InMemoryContactRepository(original);

    const nameOnly = await syncRecipient(repo, facts());
    assert.equal(nameOnly.status, "unresolved");
    assert.equal(nameOnly.email, null);

    const withNewAddress = await syncRecipient(
        repo,
        facts({ mentionedEmail: "minsu3@example.com" }),
    );
    assert.equal(withNewAddress.status, "unresolved");
    assert.equal(withNewAddress.email, null);

    assert.deepEqual(snapshot(repo), [
        "김민수:minsu1@example.com",
        "김민수:minsu2@example.com",
    ]);
});

test("음성에 나온 주소 형식이 잘못되면 unresolved이고 연락처를 만들지 않는다", async () => {
    const repo = new InMemoryContactRepository();

    const result = await syncRecipient(
        repo,
        facts({ recipientName: "박지영", mentionedEmail: "not-an-email" }),
    );

    assert.equal(result.status, "unresolved");
    assert.equal(result.email, null);
    assert.deepEqual(snapshot(repo), []);
});

// 실제 한국어 음성에서 전사된 "민수@example.com"처럼 ASCII가 아닌 주소가 나온 적이 있다.
// 도메인이 이를 받아 주소록에 저장하면 그래프 상태 검증(z.email())이 실패해 500이 나고,
// 잘못된 연락처가 남아 같은 이름의 이후 요청이 모두 실패한다.
test("비ASCII 로컬 파트 주소는 unresolved이고 연락처로 저장하지 않는다", async () => {
    const repo = new InMemoryContactRepository();

    const result = await syncRecipient(
        repo,
        facts({ mentionedEmail: "민수@example.com" }),
    );

    assert.equal(result.status, "unresolved");
    assert.equal(result.email, null);
    assert.deepEqual(snapshot(repo), []);
});

test("도메인 EmailAddress가 받는 주소는 그래프 상태 스키마(z.email)도 받는다", () => {
    const candidates = [
        "minsu@example.com",
        "first.last+tag@sub.example.co.kr",
        "MinSu@Example.COM",
        "민수@example.com",
        "a b@example.com",
        "a@example",
        "a@例え.jp",
        "a..b@example.com",
        ".a@example.com",
        "a@b.c",
    ];

    for (const raw of candidates) {
        let domainAccepts = true;
        try {
            EmailAddress.create(raw);
        } catch {
            domainAccepts = false;
        }
        if (domainAccepts) {
            // 도메인이 받은 값은 상태에 실려 체크포인트에 저장될 수 있어야 한다.
            const normalized = raw.trim().toLowerCase();
            assert.ok(
                z.email().safeParse(normalized).success,
                `도메인은 받지만 상태 스키마가 거부한다: ${raw}`,
            );
        }
    }
});

test("수신자 이름이 없으면 unresolved이고 주소록을 건드리지 않는다", async () => {
    const repo = new InMemoryContactRepository([
        Contact.create("김민수", "minsu@example.com"),
    ]);

    const result = await syncRecipient(
        repo,
        facts({ recipientName: null, mentionedEmail: "x@example.com" }),
    );

    assert.equal(result.status, "unresolved");
    assert.equal(result.email, null);
    assert.deepEqual(snapshot(repo), ["김민수:minsu@example.com"]);
});

test("동명이인이면 그래프가 검수·발송 없이 needs_review로 끝나고 사유를 남긴다", async () => {
    const writer = new ScriptedMailWriter([4]);
    const sender = new SimulatedMailSender(() => {});
    const graph = buildVoiceMailGraph(
        {
            transcriber: new FixedTranscriber(),
            writer,
            contacts: new InMemoryContactRepository([
                Contact.create("김민수", "minsu1@example.com"),
                Contact.create("김민수", "minsu2@example.com"),
            ]),
            sender,
        },
        new MemorySaver(),
    );
    const process = new ProcessVoiceMail(new LangGraphVoiceMailWorkflow(graph));

    const summary = await process.execute({
        threadId: randomUUID(),
        audio: SAMPLE_AUDIO,
    });

    assert.equal(summary.status, "needs_review");
    assert.equal(summary.contact_status, "unresolved");
    assert.equal(summary.recipient_email, null);
    assert.equal(typeof summary.review_reason, "string"); // 화면이 보류 사유를 보여 줄 수 있다.
    assert.equal(writer.critiqueCalls, 0);
    assert.equal(sender.sent.length, 0);
});
