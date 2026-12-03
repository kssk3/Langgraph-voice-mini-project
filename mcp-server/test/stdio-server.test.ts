import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

// 진짜 백엔드 대신 HTTP 계약만 흉내 내는 서버. MCP 서버는 이 주소를 BACKEND_BASE_URL로 받는다.
const KNOWN_THREAD = randomUUID();
const SUMMARY = {
  thread_id: KNOWN_THREAD,
  status: "simulated_sent",
  transcript: "김민수 님께 회의 안건을 보내 달라고 요청해 줘",
  recipient_name: "김민수",
  recipient_email: "minsu@example.com",
  subject: "회의 안건 요청",
  body: "김민수 님, 회의 안건을 보내 주세요.",
  deadline: "12월 7일 오후 3시",
  quality_score: 4,
  feedback: "좋다",
  iteration_count: 0,
  contact_status: "matched",
  review_reason: null,
};

const received: { contentType: string; bytes: number }[] = [];
let historyGets = 0;
// 이 ID로 조회하면 2xx인데 JSON이 아닌 본문을 준다(프록시 오류 페이지 등).
const BROKEN_THREAD = randomUUID();

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

let backend: Server;
let backendUrl: string;
let workDir: string;
const packageDir = fileURLToPath(new URL("..", import.meta.url));

before(async () => {
  backend = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET") historyGets++;
    if (req.method === "GET" && req.url === `/v1/voice-mail/${BROKEN_THREAD}/history`) {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end("<html>gateway</html>");
    }
    if (req.method === "GET" && req.url === `/v1/voice-mail/${KNOWN_THREAD}/history`) {
      return send(200, { latest: SUMMARY, completed: true, checkpoints: [] });
    }
    if (req.method === "GET" && req.url?.startsWith("/v1/voice-mail/")) {
      return send(404, { code: "THREAD_NOT_FOUND", message: "저장된 실행 이력이 없다" });
    }
    if (req.method === "POST" && req.url === "/v1/voice-mail/process") {
      const body = await readBody(req);
      received.push({ contentType: req.headers["content-type"] ?? "", bytes: body.length });
      const threadId = /name="thread_id"\r\n\r\n([0-9a-f-]+)/.exec(body.toString("latin1"))?.[1];
      if (threadId === KNOWN_THREAD) {
        return send(409, { code: "DUPLICATE_THREAD", message: "이미 사용한 thread_id다" });
      }
      return send(200, { ...SUMMARY, thread_id: threadId });
    }
    send(404, { code: "BAD_REQUEST", message: "unknown route" });
  });
  await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
  backendUrl = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;
  workDir = await mkdtemp(join(tmpdir(), "voice-mail-mcp-"));
});

after(() => backend.close());

// MCP 클라이언트가 하듯 서버를 자식 프로세스로 띄우고 stdio로 대화한다.
async function connect(baseUrl: string): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/main.ts"],
    cwd: packageDir,
    env: { PATH: process.env.PATH ?? "", BACKEND_BASE_URL: baseUrl },
    stderr: "ignore",
  });
  await client.connect(transport);
  return client;
}

function textOf(result: { content?: unknown }): string {
  const blocks = (result.content ?? []) as { type: string; text?: string }[];
  return blocks.map((b) => b.text ?? "").join("\n");
}

test("도구 목록에 이력 조회와 음성 처리 도구가 있다", async () => {
  const client = await connect(backendUrl);
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["get_voice_mail_history", "process_voice_mail"]);
    const processTool = tools.find((t) => t.name === "process_voice_mail")!;
    // 호출자가 ID를 먼저 정해야 응답을 잃어도 같은 ID로 이력을 찾을 수 있다.
    assert.deepEqual([...(processTool.inputSchema.required ?? [])].sort(), ["audio_path", "thread_id"]);
    // 기존 연락처의 이메일을 덮어쓸 수 있으므로 additive-only가 아니다.
    assert.equal(processTool.annotations?.destructiveHint, true);
  } finally {
    await client.close();
  }
});

test("있는 thread_id의 이력을 조회한다", async () => {
  const client = await connect(backendUrl);
  try {
    const result = await client.callTool({
      name: "get_voice_mail_history",
      arguments: { thread_id: KNOWN_THREAD },
    });
    assert.notEqual(result.isError, true);
    const parsed = JSON.parse(textOf(result));
    assert.equal(parsed.completed, true);
    assert.equal(parsed.latest.subject, "회의 안건 요청");
  } finally {
    await client.close();
  }
});

test("없는 thread_id는 백엔드 오류 코드를 담은 도구 오류로 전달한다", async () => {
  const client = await connect(backendUrl);
  try {
    const result = await client.callTool({
      name: "get_voice_mail_history",
      arguments: { thread_id: randomUUID() },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /THREAD_NOT_FOUND/);
  } finally {
    await client.close();
  }
});

test("UUID가 아닌 thread_id는 백엔드를 부르기 전에 거절한다", async () => {
  const client = await connect(backendUrl);
  try {
    const before = historyGets;
    const result = await client.callTool({
      name: "get_voice_mail_history",
      arguments: { thread_id: "not-a-uuid" },
    });
    assert.equal(result.isError, true);
    assert.equal(historyGets, before, "검증에 실패한 입력으로 백엔드를 부르면 안 된다");
  } finally {
    await client.close();
  }
});

test("로컬 음성 파일을 multipart로 백엔드에 보내고 thread_id를 돌려준다", async () => {
  const audioPath = join(workDir, "memo.wav");
  await writeFile(audioPath, Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1"));
  const client = await connect(backendUrl);
  try {
    const before = received.length;
    const threadId = randomUUID();
    const result = await client.callTool({
      name: "process_voice_mail",
      arguments: { audio_path: audioPath, thread_id: threadId },
    });
    assert.notEqual(result.isError, true);
    const parsed = JSON.parse(textOf(result));
    assert.equal(parsed.thread_id, threadId);
    assert.equal(parsed.status, "simulated_sent");
    assert.equal(received.length, before + 1);
    assert.match(received.at(-1)!.contentType, /^multipart\/form-data; boundary=/);
  } finally {
    await client.close();
  }
});

test("없는 파일·지원하지 않는 확장자는 백엔드를 부르지 않고 도구 오류로 알린다", async () => {
  const textPath = join(workDir, "note.txt");
  await writeFile(textPath, "hello");
  const client = await connect(backendUrl);
  try {
    const before = received.length;
    const missing = await client.callTool({
      name: "process_voice_mail",
      arguments: { audio_path: join(workDir, "nope.wav"), thread_id: randomUUID() },
    });
    assert.equal(missing.isError, true);
    const wrongExt = await client.callTool({
      name: "process_voice_mail",
      arguments: { audio_path: textPath, thread_id: randomUUID() },
    });
    assert.equal(wrongExt.isError, true);
    assert.match(textOf(wrongExt), /UNSUPPORTED_AUDIO/);
    assert.equal(received.length, before);
  } finally {
    await client.close();
  }
});

test("백엔드에 연결하지 못하면 BACKEND_UNAVAILABLE 도구 오류를 돌려준다", async () => {
  const client = await connect("http://127.0.0.1:1");
  try {
    const result = await client.callTool({
      name: "get_voice_mail_history",
      arguments: { thread_id: KNOWN_THREAD },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /BACKEND_UNAVAILABLE/);
  } finally {
    await client.close();
  }
});

test("thread_id 없이 음성 처리를 부르면 백엔드를 부르지 않고 거절한다", async () => {
  const audioPath = join(workDir, "memo2.wav");
  await writeFile(audioPath, Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1"));
  const client = await connect(backendUrl);
  try {
    const before = received.length;
    const result = await client.callTool({
      name: "process_voice_mail",
      arguments: { audio_path: audioPath },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /thread_id/);
    assert.equal(received.length, before);
  } finally {
    await client.close();
  }
});

test("2xx라도 본문이 JSON이 아니면 성공으로 돌려주지 않는다", async () => {
  const client = await connect(backendUrl);
  try {
    const result = await client.callTool({
      name: "get_voice_mail_history",
      arguments: { thread_id: BROKEN_THREAD },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^\[(INTERNAL|BACKEND_UNAVAILABLE)\]/);
  } finally {
    await client.close();
  }
});

test("이미 쓴 thread_id면 남의 이력을 읽으라고 하지 않고 새 UUID로 다시 처리하라고 안내한다", async () => {
  const audioPath = join(workDir, "memo3.wav");
  await writeFile(audioPath, Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1"));
  const client = await connect(backendUrl);
  try {
    const result = await client.callTool({
      name: "process_voice_mail",
      arguments: { audio_path: audioPath, thread_id: KNOWN_THREAD },
    });
    assert.equal(result.isError, true);
    const text = textOf(result);
    assert.match(text, /^\[DUPLICATE_THREAD\]/);
    assert.match(text, /새 UUID/);
  } finally {
    await client.close();
  }
});
