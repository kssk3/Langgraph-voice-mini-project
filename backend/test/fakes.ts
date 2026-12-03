import type {
    AudioInput,
    ExtractionResult,
    MailFacts,
    MailWriter,
    Transcriber,
} from "../src/application/ports.js";
import { DraftReview } from "../src/domain/draft-review.js";
import { EmailDraft } from "../src/domain/email-draft.js";

export const SAMPLE_TRANSCRIPT =
    "김민수 님께 12월 7일 오후 3시까지 회의 안건을 보내 달라고 요청해 줘";

export const SAMPLE_AUDIO: AudioInput = {
    data: new Uint8Array([1, 2, 3]),
    format: "wav",
};

export class FixedTranscriber implements Transcriber {
    constructor(private readonly transcript = SAMPLE_TRANSCRIPT) {}

    async transcribe(): Promise<string> {
        return this.transcript;
    }
}

const DEFAULT_FACTS: MailFacts = {
    recipientName: "김민수",
    mentionedEmail: null,
    emailChangeRequested: false,
    purpose: "회의 안건 송부 요청",
    deadline: "12월 7일 오후 3시",
};

// 검수 점수를 순서대로 돌려주는 대역. [2, 3, 4]면 초안 2점 → 보완1 3점 → 보완2 4점.
export class ScriptedMailWriter implements MailWriter {
    critiqueCalls = 0;
    refineCalls = 0;

    constructor(
        private readonly scores: number[],
        private readonly facts: MailFacts = DEFAULT_FACTS,
    ) {}

    async extract(): Promise<ExtractionResult> {
        return {
            facts: this.facts,
            draft: EmailDraft.create(
                "회의 안건 요청",
                "김민수 님, 12월 7일 오후 3시까지 회의 안건을 보내 주세요.",
                this.facts.deadline,
            ),
        };
    }

    async critique(): Promise<DraftReview> {
        const score = this.scores[this.critiqueCalls++];
        if (score === undefined) throw new Error("준비된 점수가 부족하다");
        return DraftReview.create(
            score,
            score >= 4 ? "좋다" : "더 공손하게 다듬을 것",
        );
    }

    async refine(_transcript: string, draft: EmailDraft): Promise<EmailDraft> {
        this.refineCalls++;
        return draft.revise(
            `[보완${this.refineCalls}] ${draft.subject}`,
            draft.body,
        );
    }
}
