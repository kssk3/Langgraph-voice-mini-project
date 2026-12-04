import { z } from "zod";

// Structured Outputs는 모든 필드를 required로 요구한다. 모르는 값은 optional이 아니라 null로 받는다.
export const ExtractionSchema = z.object({
    recipient_name: z
        .string()
        .nullable()
        .describe("메일을 받는 사람 이름. 없으면 null"),
    mentioned_email: z
        .string()
        .nullable()
        .describe("음성에서 직접 말한 이메일 주소. 없으면 null"),
    email_change_requested: z
        .boolean()
        .describe("기존 연락처 주소를 바꿔 달라는 명시적 요청이 있었는가"),
    purpose: z.string().nullable().describe("용건 한 문장"),
    deadline: z
        .string()
        .nullable()
        .describe("원문에 나온 마감 기한 문구 그대로. 없으면 null"),
    subject: z.string().describe("비즈니스 메일 제목"),
    body: z.string().describe("공손한 한국어 비즈니스 메일 본문"),
});

export const ReviewSchema = z.object({
    score: z.number().int().min(1).max(5).describe("1 ~ 5 정수"),
    feedback: z.string().describe("점수의 근거와 고칠 점"),
});

export const RevisionSchema = z.object({
    subject: z.string(),
    body: z.string(),
});
