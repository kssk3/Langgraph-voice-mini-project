import type { ContactStatus } from "./sync-recipient.js";

export type VoiceMailStatus = "processing" | "simulated_sent" | "needs_review";

// API 화면이 읽는 요약. 그래프 상태 이름(snake_case)과 HTTP 응답 이름을 맞춘다.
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
