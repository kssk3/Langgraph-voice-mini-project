import { readFile, stat } from "node:fs/promises";
import { basename, extname, isAbsolute } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { BackendError, BackendResult, VoiceMailBackend } from "./backend-client.js";

// 백엔드와 같은 한도. 넘는 파일은 보내기 전에 거절해 왕복을 아낀다.
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const AUDIO_EXTENSIONS = new Set([".wav", ".mp3"]);

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

// 도구 오류는 예외가 아니라 isError 결과로 돌려준다. 모델이 code를 읽고 다음 행동을 고를 수 있다.
function fail(error: BackendError, hint?: string): ToolResult {
  const lines = [`[${error.code}] ${error.message}`];
  if (error.fields) lines.push(`fields: ${JSON.stringify(error.fields)}`);
  if (hint) lines.push(hint);
  return { content: [{ type: "text", text: lines.join("\n") }], isError: true };
}

function toResult(result: BackendResult<unknown>, hint?: string): ToolResult {
  return result.ok ? ok(result.data) : fail(result.error, hint);
}

// 파일 전달 계약: stdio 서버는 클라이언트와 같은 컴퓨터에서 돌므로 로컬 절대 경로를 받는다.
async function readAudio(path: string): Promise<{ ok: true; bytes: Buffer } | { ok: false; error: BackendError }> {
  if (!isAbsolute(path)) {
    return { ok: false, error: { code: "INVALID_REQUEST", message: "audio_path는 절대 경로여야 한다" } };
  }
  if (!AUDIO_EXTENSIONS.has(extname(path).toLowerCase())) {
    return { ok: false, error: { code: "UNSUPPORTED_AUDIO", message: "WAV 또는 MP3 파일만 처리한다" } };
  }
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("not a file");
    if (info.size > MAX_AUDIO_BYTES) {
      return { ok: false, error: { code: "AUDIO_TOO_LARGE", message: "파일은 5 MiB 이하여야 한다" } };
    }
    return { ok: true, bytes: await readFile(path) };
  } catch {
    return { ok: false, error: { code: "INVALID_REQUEST", message: `파일을 읽을 수 없다: ${path}` } };
  }
}

export function createVoiceMailServer(backend: VoiceMailBackend): McpServer {
  const server = new McpServer({ name: "voice-mail", version: "0.1.0" });

  server.registerTool(
    "get_voice_mail_history",
    {
      title: "음성 메일 실행 이력 조회",
      description:
        "thread_id로 음성 메모 처리 결과와 체크포인트 이력을 조회한다. latest는 최종 요약, completed가 false면 아직 실행 중이거나 도중에 멈춘 실행이다.",
      inputSchema: z.object({
        thread_id: z.uuid().describe("process_voice_mail을 부를 때 넘긴 thread_id"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ thread_id }) => toResult(await backend.history(thread_id)),
  );

  server.registerTool(
    "process_voice_mail",
    {
      title: "음성 메모로 메일 초안 만들기",
      description:
        "로컬 WAV/MP3 음성 메모(5 MiB 이하)를 전사해 받는 사람·마감을 찾고, 메일 초안을 쓰고 검수한 뒤 모의 발송한다. 실제 메일은 보내지 않는다. 수십 초 걸릴 수 있다. 호출 전에 새 UUID v4를 만들어 thread_id로 넘기고 기억해 둔다. 응답을 받지 못하면(타임아웃 포함) 다시 처리하지 말고 같은 thread_id로 get_voice_mail_history를 먼저 조회한다.",
      inputSchema: z.object({
        audio_path: z.string().min(1).describe("음성 파일의 절대 경로 (.wav 또는 .mp3)"),
        // 필수: 응답을 잃어도 호출자가 이 ID로 이력을 찾을 수 있어야 한다(PLAN의 재시도 규칙).
        thread_id: z.uuid().describe(
          "호출자가 새로 만든 무작위 UUID v4. 처리마다 새 값을 쓰고, 예시 UUID를 그대로 쓰지 않는다.",
        ),
      }),
      // 주소록에 연락처를 추가하거나 기존 이메일을 덮어쓸 수 있다(additive-only가 아님). 모델도 호출한다.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ audio_path, thread_id }) => {
      const audio = await readAudio(audio_path);
      if (!audio.ok) return fail(audio.error);
      const result = await backend.process(thread_id, audio.bytes, basename(audio_path));
      if (!result.ok && result.error.code === "DUPLICATE_THREAD") {
        // 모델이 만든 UUID는 무작위라는 보장이 없다(예: 문서 예시 UUID 재사용). 겹친 ID의 이력은 남의 결과다.
        return fail(
          result.error,
          `thread_id: ${thread_id} — 이 ID로 직접 처리를 요청한 적이 있다면 get_voice_mail_history로 그 결과를 조회한다. ` +
            "이 대화에서 처음 쓴 ID라면 다른 실행과 겹친 것이므로, 그 이력을 이 메모의 결과로 쓰지 말고 새 UUID로 다시 처리한다.",
        );
      }
      return toResult(
        result,
        `thread_id: ${thread_id} — 처리 결과를 모르면 다시 처리하지 말고 get_voice_mail_history로 이 ID를 먼저 조회한다.`,
      );
    },
  );

  return server;
}
