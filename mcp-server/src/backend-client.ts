// 백엔드 REST 계약(backend/docs/handcoding/05-rest-api.md)을 부르는 얇은 클라이언트.
// MCP 서버는 백엔드 코드를 import하지 않는다. Next.js처럼 HTTP 계약의 소비자일 뿐이다.

export interface BackendError {
  code: string; // 백엔드 공통 오류 코드 + 이 모듈의 BACKEND_UNAVAILABLE
  message: string;
  fields?: Record<string, string[] | undefined>;
}

export type BackendResult<T> = { ok: true; data: T } | { ok: false; error: BackendError };

function isBackendError(value: unknown): value is BackendError {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { code?: unknown }).code === "string" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

export class VoiceMailBackend {
  constructor(private readonly baseUrl: string) {}

  history(threadId: string): Promise<BackendResult<unknown>> {
    return this.call(`/v1/voice-mail/${encodeURIComponent(threadId)}/history`);
  }

  process(threadId: string, audio: Uint8Array, filename: string): Promise<BackendResult<unknown>> {
    const form = new FormData();
    form.append("thread_id", threadId);
    form.append("audio", new Blob([new Uint8Array(audio)]), filename);
    return this.call("/v1/voice-mail/process", { method: "POST", body: form });
  }

  private async call(path: string, init?: RequestInit): Promise<BackendResult<unknown>> {
    let status: number;
    let text: string;
    try {
      const response = await fetch(new URL(path, this.baseUrl), init);
      status = response.status;
      // 본문을 다 읽기 전에 연결이 끊겨도 "연결 실패"로 본다. 프론트 프록시와 같은 규칙이다.
      text = await response.text();
    } catch {
      return {
        ok: false,
        error: { code: "BACKEND_UNAVAILABLE", message: `백엔드(${this.baseUrl})에 연결할 수 없다` },
      };
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // 2xx라도 계약(JSON)이 아니면 성공이 아니다. 프록시 오류 페이지 같은 경우다.
      return {
        ok: false,
        error: { code: "INTERNAL", message: `백엔드가 JSON이 아닌 응답(HTTP ${status})을 돌려줬다` },
      };
    }
    if (status >= 200 && status < 300) return { ok: true, data: body };
    if (isBackendError(body)) return { ok: false, error: body };
    return { ok: false, error: { code: "INTERNAL", message: `백엔드가 HTTP ${status}를 돌려줬다` } };
  }
}
