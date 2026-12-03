import { StateSchema } from "@langchain/langgraph";
import { z } from "zod";
import { AudioInputSchema } from "../../application/schemas.js";

const nullableText = () => z.string().nullable().default(null);

// 체크포인트에 저장되는 값만 둔다.
// LangGraph는 입력과 노드가 반환한 부분 상태를 이 스키마로 런타임 검증한다.
// 오디오 바이트 DB 연결은 실행 컨텍스트로 보낸다.
export const VoiceMailState = new StateSchema({
    transcript: nullableText(),
    recipient_name: nullableText(),
    mentioned_email: nullableText(),
    email_change_requested: z.boolean().default(false),
    purpose: nullableText(),
    deadline: nullableText(),
    recipient_email: z.email().nullable().default(null),
    contact_status: z
        .enum(["matched", "created", "updated", "unresolved"])
        .nullable()
        .default(null),
    subject: nullableText(),
    body: nullableText(),
    quality_score: z.number().int().min(1).max(5).nullable().default(null),
    feedback: nullableText(),
    review_reason: nullableText(),
    iteration_count: z.number().int().min(0).default(0),
    status: z
        .enum(["processing", "simulated_sent", "needs_review"])
        .default("processing"),
});

export type VoiceMailValues = typeof VoiceMailState.State;
export type VoiceMailUpdate = typeof VoiceMailState.Update;

// 실행마다 바뀌지만 체크포인트에는 남기지 않을 값. invoke 시작 시 이 스키마로 검증된다.
export const VoiceMailContext = z.object({
    threadId: z.string().min(1),
    audio: AudioInputSchema,
});

export type VoiceMailContextValue = z.infer<typeof VoiceMailContext>;
