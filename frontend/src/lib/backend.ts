// 라우트 핸들러(서버)에서만 import한다. 브라우저는 같은 출처의 /api/*만 부른다.
// 백엔드 주소(BACKEND_BASE_URL)는 Next.js 서버만 안다.
export function backendUrl(path: string): string {
  const base = process.env.BACKEND_BASE_URL ?? "http://127.0.0.1:4000";
  return new URL(path, base).toString();
}

// 백엔드 응답(성공·오류)을 상태 코드 그대로 전달한다. 연결 자체가 안 되면 503으로 알린다.
export async function relay(path: string, init?: RequestInit): Promise<Response> {
  try {
    const response = await fetch(backendUrl(path), { ...init, cache: "no-store" });
    // 본문을 읽는 도중 연결이 끊겨도 같은 503으로 알린다.
    const body = await response.text();
    return new Response(body, {
      status: response.status,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return Response.json(
      { code: "BACKEND_UNAVAILABLE", message: "백엔드 서버에 연결할 수 없다" },
      { status: 503 },
    );
  }
}
