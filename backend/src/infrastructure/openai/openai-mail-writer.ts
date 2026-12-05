import { initChatModel } from "langchain";
import type { ExtractionResult, MailWriter } from "../../application/ports.js";
import { DraftReview } from "../../domain/draft-review.js";
import { EmailDraft } from "../../domain/email-draft.js";
import { callModel } from "../call-model.js";
import { ExtractionSchema, ReviewSchema, RevisionSchema } from "./schemas.js";

const EXTRACT_PROMPT = `너는 음성 메모를 비즈니스 메일로 바꾸는 비서다.
전사문에 있는 사실만 사용한다. 이름·이메일·기한을 지어내지 말고 없으면 null로 둔다.`;

const CRITIQUE_PROMPT = `너는 비즈니스 메일 검수자다. 공손한 어조, 요청의 명확성, 마감 기한 포함 여부를 1~5점 정수로 채점한다.
초안의 기한이 전사문과 다르거나 빠졌으면 3점 이하로 준다.`;

const REFINE_PROMPT = `피드백을 반영해 제목과 본문을 고친다. 수신자와 전사문의 기한 문구는 바꾸지 않는다.`;

export class OpenAiMailWriter implements MailWriter {
    private constructor(
        private readonly model: Awaited<ReturnType<typeof initChatModel>>,
    ) {}

    static async create(modelName: string): Promise<OpenAiMailWriter> {
        // gpt-6-luna는 temperature 파라미터를 받지 않는다(넣으면 400 unsupported_parameter).
        const model = await initChatModel(modelName, {
            modelProvider: "openai",
            useResponsesApi: true,
        });
        return new OpenAiMailWriter(model);
    }

    async extract(transcript: string): Promise<ExtractionResult> {
        // 모델 응답도 외부 입력이다.
        // withStructuredOutput이 Zod로 파싱해 형식이 다르면 예외를 던진다.

        const out = await callModel("엔티티 추출", () =>
            this.model
                .withStructuredOutput(ExtractionSchema, {
                    name: "voice_mail_extraction",
                })
                .invoke([
                    { role: "system", content: EXTRACT_PROMPT },
                    { role: "user", content: `전사문:\n${transcript}` },
                ]),
        );

        return {
            facts: {
                recipientName: out.recipient_name,
                mentionedEmail: out.mentioned_email,
                emailChangeRequested: out.email_change_requested,
                purpose: out.purpose,
                deadline: out.deadline,
            },
            draft: EmailDraft.create(out.subject, out.body, out.deadline),
        };
    }

    async critique(
        transcript: string,
        draft: EmailDraft,
    ): Promise<DraftReview> {
        const out = await callModel("초안 검수", () =>
            this.model
                .withStructuredOutput(ReviewSchema, { name: "draft_review" })
                .invoke([
                    { role: "system", content: CRITIQUE_PROMPT },
                    {
                        role: "user",
                        content: `전사문:\n${transcript}\n\n기한: ${draft.deadline ?? "없음"}\n제목: ${draft.subject}\n본문:\n${draft.body}`,
                    },
                ]),
        );
        return DraftReview.create(out.score, out.feedback);
    }

    async refine(
        transcript: string,
        draft: EmailDraft,
        review: DraftReview,
    ): Promise<EmailDraft> {
        const out = await callModel("초안 보완", () =>
            this.model
                .withStructuredOutput(RevisionSchema, { name: "draft_revision" })
                .invoke([
                    { role: "system", content: REFINE_PROMPT },
                    {
                        role: "user",
                        content: `전사문:\n${transcript}\n\n피드백(${review.score}점):
                        ${review.feedback}\n\n제목: ${draft.subject}\n본문:\n${draft.body}
                        `,
                    },
                ]),
        );
        return draft.revise(out.subject, out.body);
    }
}
