import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
    DuplicateThreadError,
    ModelUnavailableError,
} from "../src/application/errors.js";
import { GetVoiceMailHistory } from "../src/application/get-voice-mail-history.js";
import type { AudioInput, VoiceMailWorkflow } from "../src/application/ports.js";
import { ProcessVoiceMail } from "../src/application/process-voice-mail.js";
import type { VoiceMailSummary } from "../src/application/voice-mail-summary.js";
import { buildApp } from "../src/presentation/http/app.js";
import { ERROR_STATUS } from "../src/presentation/http/error-codes.js";
import { SAMPLE_AUDIO } from "./fakes.js";

const WAV_HEADER = Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1");

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

const summary = (threadId: string): VoiceMailSummary => ({
    thread_id: threadId,
    status: "simulated_sent",
    transcript: null,
    recipient_name: null,
    recipient_email: null,
    subject: null,
    body: null,
    deadline: null,
    quality_score: null,
    feedback: null,
    iteration_count: 0,
    contact_status: null,
    review_reason: null,
});

// 그래프 대신 run()의 동작을 테스트가 정하는 워크플로 대역. 저장된 이력은 항상 없다.
class StubWorkflow implements VoiceMailWorkflow {
    readonly runs: string[] = [];
    readonly started = deferred<void>();

    constructor(
        private readonly onRun: (threadId: string) => Promise<VoiceMailSummary>,
    ) {}

    async run(threadId: string, _audio: AudioInput): Promise<VoiceMailSummary> {
        this.runs.push(threadId);
        this.started.resolve();
        return this.onRun(threadId);
    }

    async exists(): Promise<boolean> {
        return false;
    }

    async history(): Promise<null> {
        return null;
    }
}

function appFor(workflow: VoiceMailWorkflow) {
    return buildApp({
        processVoiceMail: new ProcessVoiceMail(workflow),
        getHistory: new GetVoiceMailHistory(workflow),
    });
}

async function multipart(threadId: string, audioField = "audio") {
    const form = new FormData();
    form.append("thread_id", threadId);
    form.append(audioField, new Blob([new Uint8Array(WAV_HEADER)]), "memo.wav");
    const request = new Request("http://local", { method: "POST", body: form });
    return {
        payload: Buffer.from(await request.arrayBuffer()),
        headers: { "content-type": request.headers.get("content-type") ?? "" },
    };
}

test("처리 중인 thread_id로 다시 요청하면 DuplicateThreadError이고 그래프는 한 번만 실행된다", async () => {
    const gate = deferred<VoiceMailSummary>();
    const workflow = new StubWorkflow(() => gate.promise);
    const process = new ProcessVoiceMail(workflow);
    const threadId = randomUUID();

    const first = process.execute({ threadId, audio: SAMPLE_AUDIO });
    await assert.rejects(
        process.execute({ threadId, audio: SAMPLE_AUDIO }),
        DuplicateThreadError,
    );

    gate.resolve(summary(threadId));
    assert.equal((await first).thread_id, threadId);
    assert.equal(workflow.runs.length, 1);
});

test("서로 다른 thread_id는 동시에 처리할 수 있다", async () => {
    const gate = deferred<VoiceMailSummary>();
    const workflow = new StubWorkflow((threadId) =>
        gate.promise.then(() => summary(threadId)),
    );
    const process = new ProcessVoiceMail(workflow);
    const [a, b] = [randomUUID(), randomUUID()];

    const results = Promise.all([
        process.execute({ threadId: a, audio: SAMPLE_AUDIO }),
        process.execute({ threadId: b, audio: SAMPLE_AUDIO }),
    ]);
    gate.resolve(summary("unused"));

    assert.deepEqual(
        (await results).map((result) => result.thread_id),
        [a, b],
    );
});

test("처리가 실패하면 예약이 풀려 같은 ID를 이력 기준으로 다시 판단할 수 있다", async () => {
    let calls = 0;
    const workflow = new StubWorkflow(async (threadId) => {
        if (++calls === 1) throw new Error("일시적 실패");
        return summary(threadId);
    });
    const process = new ProcessVoiceMail(workflow);
    const threadId = randomUUID();

    await assert.rejects(
        process.execute({ threadId, audio: SAMPLE_AUDIO }),
        /일시적 실패/,
    );

    // 예약이 남아 있었다면 여기서 DuplicateThreadError가 난다.
    assert.equal(
        (await process.execute({ threadId, audio: SAMPLE_AUDIO })).thread_id,
        threadId,
    );
});

test("HTTP: 처리 중인 thread_id의 두 번째 요청은 409 DUPLICATE_THREAD", async () => {
    const gate = deferred<VoiceMailSummary>();
    const workflow = new StubWorkflow(() => gate.promise);
    const app = appFor(workflow);
    const threadId = randomUUID();

    const first = app.inject({
        method: "POST",
        url: "/v1/voice-mail/process",
        ...(await multipart(threadId)),
    });
    await workflow.started.promise; // 첫 요청이 그래프 실행에 들어간 뒤에 두 번째를 보낸다.

    const second = await app.inject({
        method: "POST",
        url: "/v1/voice-mail/process",
        ...(await multipart(threadId)),
    });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().code, "DUPLICATE_THREAD");

    gate.resolve(summary(threadId));
    assert.equal((await first).statusCode, 200);
    assert.equal(workflow.runs.length, 1);
});

// 클라이언트가 파일 필드 이름을 틀리기 쉽다(예: -F file=@memo.wav).
// 읽지 않은 파일 파트가 남으면 multipart 순회가 끝나지 않아 응답이 영원히 오지 않는다.
test("HTTP: audio가 아닌 이름의 파일 필드는 멈추지 않고 400 INVALID_FORM", { timeout: 5000 }, async () => {
    const workflow = new StubWorkflow(async (threadId) => summary(threadId));
    const app = appFor(workflow);

    const res = await app.inject({
        method: "POST",
        url: "/v1/voice-mail/process",
        ...(await multipart(randomUUID(), "file")),
    });

    assert.equal(res.statusCode, 400);
    assert.equal(res.json().code, "INVALID_FORM");
    assert.ok(res.json().fields.audio);
    assert.equal(workflow.runs.length, 0); // 거절된 요청은 그래프를 호출하지 않는다.
});

test("HTTP: 모델 호출 실패는 502 MODEL_UNAVAILABLE", async () => {
    const app = appFor(
        new StubWorkflow(async () => {
            throw new ModelUnavailableError("모델 연결 실패");
        }),
    );

    const res = await app.inject({
        method: "POST",
        url: "/v1/voice-mail/process",
        ...(await multipart(randomUUID())),
    });

    assert.equal(res.statusCode, 502);
    assert.equal(res.json().code, "MODEL_UNAVAILABLE");
    assert.equal(res.statusCode, ERROR_STATUS[res.json().code as "MODEL_UNAVAILABLE"]);
});

test("HTTP: 예상하지 못한 오류는 500 INTERNAL이고 내부 오류 문구를 응답에 싣지 않는다", async () => {
    const secret = "password=hunter2 host=db.internal";
    const app = appFor(
        new StubWorkflow(async () => {
            throw new Error(secret);
        }),
    );

    const res = await app.inject({
        method: "POST",
        url: "/v1/voice-mail/process",
        ...(await multipart(randomUUID())),
    });

    assert.equal(res.statusCode, 500);
    assert.equal(res.json().code, "INTERNAL");
    assert.ok(!res.body.includes("hunter2"));
    assert.ok(!res.body.includes("db.internal"));
});
