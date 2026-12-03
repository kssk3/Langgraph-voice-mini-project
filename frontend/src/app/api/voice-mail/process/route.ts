import { relay } from "@/lib/backend";

// 그래프 실행(전사 → 추출 → 검수 → 보완)은 수십 초 걸릴 수 있다.
export const maxDuration = 300;

export async function POST(request: Request): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    // multipart가 아닌 요청은 백엔드와 같은 오류 형식(400 INVALID_FORM)으로 돌려준다.
    return Response.json(
      { code: "INVALID_FORM", message: "multipart/form-data가 필요하다" },
      { status: 400 },
    );
  }
  return relay("/v1/voice-mail/process", { method: "POST", body: form });
}
