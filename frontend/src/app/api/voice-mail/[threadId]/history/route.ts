import { relay } from "@/lib/backend";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ threadId: string }> },
): Promise<Response> {
  const { threadId } = await params;
  return relay(`/v1/voice-mail/${encodeURIComponent(threadId)}/history`);
}
