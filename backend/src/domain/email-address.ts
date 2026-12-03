import { DomainError } from "./domain-error.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class EmailAddress {
    private constructor(readonly value: string) {}

    static create(raw: string): EmailAddress {
        const normalized = raw.trim().toLowerCase();
        if (!EMAIL_PATTERN.test(normalized)) {
            throw new DomainError(`유효하지 않는 이메일 주소: ${raw}`);
        }

        return new EmailAddress(normalized);
    }

    equals(other: EmailAddress): boolean {
        return this.value === other.value;
    }
}
