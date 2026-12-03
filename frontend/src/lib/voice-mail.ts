// 백엔드 API 계약(backend/docs/handcoding/05-rest-api.md, error-codes.md)을 그대로 옮긴 타입.

export type VoiceMailStatus = "processing" | "simulated_sent" | "needs_review";
export type ContactStatus = "matched" | "created" | "updated" | "unresolved";

export interface VoiceMailSummary {
  thread_id: string;
  status: VoiceMailStatus;
  transcript: string | null;
  recipient_name: string | null;
  recipient_email: string | null;
  subject: string | null;
  body: string | null;
  deadline: string | null;
  quality_score: number | null;
  feedback: string | null;
  iteration_count: number;
  contact_status: ContactStatus | null;
  review_reason: string | null;
}

export interface CheckpointSummary {
  checkpoint_id: string | null;
  created_at: string | null;
  step: number | null;
  next: string[];
  quality_score: number | null;
  iteration_count: number;
  subject: string | null;
  body: string | null;
}

export interface VoiceMailHistory {
  latest: VoiceMailSummary;
  completed: boolean;
  checkpoints: CheckpointSummary[];
}

// 백엔드 공통 오류 코드 + 프론트 프록시 전용 코드(BACKEND_UNAVAILABLE).
export type ErrorCode =
  | "INVALID_FORM"
  | "INVALID_REQUEST"
  | "BAD_REQUEST"
  | "THREAD_NOT_FOUND"
  | "DUPLICATE_THREAD"
  | "AUDIO_TOO_LARGE"
  | "UNSUPPORTED_AUDIO"
  | "INTERNAL"
  | "MODEL_UNAVAILABLE"
  | "BACKEND_UNAVAILABLE";

export interface ErrorResponse {
  code: ErrorCode;
  message: string;
  fields?: Record<string, string[] | undefined>;
}

export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;

const ERROR_TEXT: Record<ErrorCode, string> = {
  INVALID_FORM: "업로드 형식이 올바르지 않아요. 파일을 다시 선택해 주세요.",
  INVALID_REQUEST: "요청 값이 올바르지 않아요. 다시 시도해 주세요.",
  BAD_REQUEST: "요청을 처리할 수 없어요. 다시 시도해 주세요.",
  THREAD_NOT_FOUND: "저장된 기록이 없어요. 목록에서 지웠어요.",
  DUPLICATE_THREAD: "이미 처리한 요청이에요. 기록을 불러올게요.",
  AUDIO_TOO_LARGE: "파일이 너무 커요. 5MB 이하로 올려 주세요.",
  UNSUPPORTED_AUDIO: "WAV 또는 MP3 파일만 처리할 수 있어요.",
  INTERNAL: "서버에서 문제가 생겼어요. 잠시 후 다시 시도해 주세요.",
  MODEL_UNAVAILABLE: "AI 모델에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.",
  BACKEND_UNAVAILABLE: "백엔드 서버에 연결할 수 없어요. 백엔드가 켜져 있는지 확인해 주세요.",
};

export function errorText(error: ErrorResponse): string {
  return ERROR_TEXT[error.code] ?? error.message;
}

export function isErrorResponse(value: unknown): value is ErrorResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { code?: unknown }).code === "string" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}
