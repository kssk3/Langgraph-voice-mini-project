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
import {
    ERROR_STATUS,
    type ErrorCode,
} from "../src/presentation/http/error-codes.js";
import { FixedTranscriber, ScriptedMailWriter } from "./fakes.js";

const WAV_HEADER = Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1");

function setup(scores: number[]) {
    const writer = new ScriptedMailWriter(scores);
    const graph = buildVoiceMailGraph(
        {
            transcriber: new FixedTranscriber(),
            writer,
            contacts: new InMemoryContactRepository([
                Contact.create("김민수", "minsu@example.com"),
            ]),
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
async function multipart(fields: {
    threadId?: string;
    audio?: Buffer;
    filename?: string;
}) {
    const form = new FormData();
    if (fields.threadId) form.append("thread_id", fields.threadId);
    if (fields.audio)
        form.append(
            "audio",
            new Blob([new Uint8Array(fields.audio)]),
            fields.filename ?? "memo.wav",
        );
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

    const get = await app.inject({
        method: "GET",
        url: `/v1/voice-mail/${threadId}/history`,
    });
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
        app.inject({
            method: "POST",
            url: "/v1/voice-mail/process",
            ...(await multipart(fields)),
        });

    assert.equal(
        (await post({ threadId: "not-a-uuid", audio: WAV_HEADER })).statusCode,
        400,
    );
    assert.equal(
        (
            await post({
                threadId: randomUUID(),
                audio: Buffer.from("hello text"),
            })
        ).statusCode,
        415,
    );
    const big = Buffer.concat([WAV_HEADER, Buffer.alloc(MAX_AUDIO_BYTES)]);
    assert.equal(
        (await post({ threadId: randomUUID(), audio: big })).statusCode,
        413,
    );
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

    const badParam = await app.inject({
        method: "GET",
        url: "/v1/voice-mail/not-a-uuid/history",
    });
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
            ...(await multipart({
                threadId: randomUUID(),
                audio: Buffer.from("text"),
            })),
        }),
        await app.inject({
            method: "GET",
            url: `/v1/voice-mail/${randomUUID()}/history`,
        }),
        await app.inject({
            method: "GET",
            url: "/v1/voice-mail/not-a-uuid/history",
        }),
    ];
    for (const res of responses) {
        const body = res.json() as { code: ErrorCode; message: string };
        assert.equal(typeof body.message, "string");
        assert.equal(
            res.statusCode,
            ERROR_STATUS[body.code],
            `${body.code}의 상태 코드`,
        );
    }
});
