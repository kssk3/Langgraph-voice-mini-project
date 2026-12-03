import { DomainError } from "./domain-error.js";

export class EmailDraft {
    private constructor(
        readonly subject: string,
        readonly body: string,
        readonly deadline: string | null,
    ) {}

    static create(
        subject: string,
        body: string,
        deadline: string | null,
    ): EmailDraft {
        if (subject.trim().length === 0 || body.trim().length === 0) {
            throw new DomainError("메일 제목과 본문이 비어 있을 수 없습니다.");
        }
        return new EmailDraft(subject.trim(), body.trim(), deadline);
    }

    // 보완은 제목 본문만 바꾸고, 원문에서 온 기한은 그대로 둔다.
    revise(subject: string, body: string): EmailDraft {
        return EmailDraft.create(subject, body, this.deadline);
    }
}
