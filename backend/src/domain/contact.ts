import { DomainError } from "./domain-error.js";
import { EmailAddress } from "./email-address.js";

export class Contact {
    private constructor(
        readonly name: string,
        readonly email: EmailAddress,
    ) {}

    static create(name: string, email: string): Contact {
        const trimmed = name.trim();
        if (trimmed.length === 0) {
            throw new DomainError("연락처 이름이 비어 있습니다.");
        }
        return new Contact(trimmed, EmailAddress.create(email));
    }

    withEmail(email: EmailAddress): Contact {
        return new Contact(this.name, email);
    }
}
