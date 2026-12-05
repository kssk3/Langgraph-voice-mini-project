// 클라이언트(Next.js, 향후 MCP)가 분기에 쓰는 안정적인 오류 코드. 메시지는 바뀌어도 코드는 바꾸지 않는다.
// 코드가 상태 코드를 결정하므로, 같은 코드가 다른 상태로 나가는 일이 없다.
export const ERROR_STATUS = {
    INVALID_FORM: 400, // multipart 필드 누락·타입 오류 (HTTP 폼 스키마)
    INVALID_REQUEST: 400, // 유스케이스 규칙 위반: thread_id가 UUID가 아님 (HTTP의 빈 파일은 형식 판별에서 415)
    BAD_REQUEST: 400, // Fastify가 거절한 요청 (지원하지 않는 Content-Type 등)
    THREAD_NOT_FOUND: 404, // 저장된 실행 이력이 없음
    DUPLICATE_THREAD: 409, // 이미 사용했거나 처리 중인 thread_id
    AUDIO_TOO_LARGE: 413, // 5 MiB 초과
    UNSUPPORTED_AUDIO: 415, // WAV/MP3가 아님 (매직 바이트 기준)
    INTERNAL: 500, // 예상하지 못한 서버 오류
    MODEL_UNAVAILABLE: 502, // OpenAI·Gemini 호출 실패 또는 응답 스키마 위반
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ErrorResponse {
    code: ErrorCode;
    message: string;
    fields?: Record<string, string[] | undefined>;
}
