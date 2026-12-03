import type { Runtime } from "@langchain/langgraph";
import { DraftReview } from "../../domain/draft-review.js";
import { EmailDraft } from "../../domain/email-draft.js";
import type {
    ContactRepository,
    MailSender,
    MailWriter,
    Transcriber,
} from "../../application/ports.js";
import { syncRecipient } from "../../application/sync-recipient.js";
import type {
    VoiceMailContextValue,
    VoiceMailUpdate,
    VoiceMailValues,
} from "./state.js";

export interface VoiceMailDeps {
    transcriber: Transcriber;
    writer: MailWriter;
    contacts: ContactRepository;
    sender: MailSender;
}

// 체크포인트의 평평한 값 -> 도메인 객체. 값이 없으면 노드 순서가 잘못된 것이다.
function draftFrom(state: VoiceMailValues): EmailDraft {
    if (state.subject === null || state.body === null) {
        throw new Error("초안이 아직 없다.");
    }
    return EmailDraft.create(state.subject, state.body, state.deadline);
}

function requireTranscript(state: VoiceMailValues): string {
    if (state.transcript === null) throw new Error("전사문이 아직 없다");
    return state.transcript;
}

export function createNodes(deps: VoiceMailDeps) {
    return {
        async process_audio(
            _state: VoiceMailValues,
            runtime: Runtime<VoiceMailContextValue>,
        ): Promise<VoiceMailUpdate> {
            const audio = runtime.context?.audio;
            if (!audio) throw new Error("실행 컨텍스트에 audio가 없다");
            const transcript = await deps.transcriber.transcribe(audio);
            const { facts, draft } = await deps.writer.extract(transcript);
            return {
                transcript,
                recipient_name: facts.recipientName,
                mentioned_email: facts.mentionedEmail,
                email_change_requested: facts.emailChangeRequested,
                purpose: facts.purpose,
                deadline: facts.deadline,
                subject: draft.subject,
                body: draft.body,
            };
        },

        async sync_contacts(state: VoiceMailValues): Promise<VoiceMailUpdate> {
            const result = await syncRecipient(deps.contacts, {
                recipientName: state.recipient_name,
                mentionedEmail: state.mentioned_email,
                emailChangeRequested: state.email_change_requested,
                purpose: state.purpose,
                deadline: state.deadline,
            });

            return {
                contact_status: result.status,
                recipient_email: result.email,
                review_reason: result.reason,
            };
        },
        async critique_draft(state: VoiceMailValues): Promise<VoiceMailUpdate> {
            const review = await deps.writer.critique(
                requireTranscript(state),
                draftFrom(state),
            );
            return { quality_score: review.score, feedback: review.feedback };
        },

        async refine_draft(state: VoiceMailValues): Promise<VoiceMailUpdate> { 
            if (state.quality_score === null)
                throw new Error("검수 결과가 아직 없다");

            const review = DraftReview.create(state.quality_score, state.feedback ?? "");

            const revised = await deps.writer.refine(requireTranscript(state), draftFrom(state), review);

            return {
                subject: revised.subject,
                body: revised.body,
                iteration_count: state.iteration_count + 1,
            }
        },

        async send_email(
            state: VoiceMailValues,
            runtime: Runtime<VoiceMailContextValue>,
        ): Promise<VoiceMailUpdate> {
            if (state.recipient_email === null)
                throw new Error("확전된 수신자가 없다");

            const draft = draftFrom(state);
            const threadId = runtime.context?.threadId;

            if (!threadId) throw new Error("실행 컨텍스트에 threadId가 없다");
            await deps.sender.send({
                threadId,
                to: state.recipient_email,
                subject: draft.subject,
                body: draft.body,
            });
            return { status: "simulated_sent" };
        },

        async hold_for_review(
            state: VoiceMailValues,
        ): Promise<VoiceMailUpdate> {
            return {
                status: "needs_review",
                review_reason:
                    state.review_reason ??
                    "보완 2회 후에도 품질 기준(4점)에 도달하지 못했다",
            };
        },
    };
}
