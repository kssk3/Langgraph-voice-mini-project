import type { z } from "zod";
import type { Contact } from "../domain/contact.js";
import type { DraftReview } from "../domain/draft-review.js";
import type { EmailAddress } from "../domain/email-address.js";
import type { EmailDraft } from "../domain/email-draft.js";
import type { AudioFormatSchema, AudioInputSchema } from "./schemas.js";
import type {
    VoiceMailHistory,
    VoiceMailSummary,
} from "./voice-mail-summary.js";

// 타입을 스키마에서 끌어내면 "검사하는 규칙"과 "컴파일 타입"이 어긋나지 않는다.
export type AudioFormat = z.infer<typeof AudioFormatSchema>;
export type AudioInput = z.infer<typeof AudioInputSchema>;

// 전사문에서 뽑아낸 사실, 원문에 없으면 null
export interface MailFacts {
    recipientName: string | null;
    mentionedEmail: string | null;
    emailChangeRequested: boolean;
    purpose: string | null;
    deadline: string | null;
}

export interface ExtractionResult {
    facts: MailFacts;
    draft: EmailDraft;
}

export interface Transcriber {
    transcribe(audio: AudioInput): Promise<string>;
}

export interface MailWriter {
    extract(transcript: string): Promise<ExtractionResult>;
    critique(transcript: string, draft: EmailDraft): Promise<DraftReview>;
    refine(
        transcript: string,
        draft: EmailDraft,
        review: DraftReview,
    ): Promise<EmailDraft>;
}

export interface ContactRepository {
    findByName(name: string): Promise<Contact[]>;
    add(contact: Contact): Promise<void>;
    changeEmail(contact: Contact, email: EmailAddress): Promise<void>;
}

export interface SentMail {
    threadId: string;
    to: string;
    subject: string;
    body: string;
}

export interface MailSender {
    send(mail: SentMail): Promise<void>;
}

export interface VoiceMailWorkflow {
    run(threadId: string, audio: AudioInput): Promise<VoiceMailSummary>;
    exists(threadId: string): Promise<boolean>;
    history(threadId: string): Promise<VoiceMailHistory | null>;
}
