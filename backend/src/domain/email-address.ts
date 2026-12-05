import { DomainError } from "./domain-error.js";

// 그래프 상태의 z.email()과 같은 ASCII 규칙이다. 도메인이 이보다 느슨하면
// 주소록에 저장된 뒤 체크포인트 검증에서 실패해 이후 요청이 모두 500이 된다.
// 규칙이 갈라지지 않도록 test/contact-resolution.test.ts가 두 규칙의 일치를 확인한다.
const EMAIL_PATTERN =
    /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

export class EmailAddress {
    private constructor(readonly value: string) {}

    static create(raw: string): EmailAddress {
        const normalized = raw.trim().toLowerCase();
        if (!EMAIL_PATTERN.test(normalized)) {
            throw new DomainError(`유효하지 않은 이메일 주소: ${raw}`);
        }

        return new EmailAddress(normalized);
    }

    equals(other: EmailAddress): boolean {
        return this.value === other.value;
    }
}
