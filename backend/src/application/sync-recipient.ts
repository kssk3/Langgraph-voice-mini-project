import { Contact } from "../domain/contact.js";
import { DomainError } from "../domain/domain-error.js";
import { EmailAddress } from "../domain/email-address.js";
import type { ContactRepository, MailFacts } from "./ports.js";

export type ContactStatus = "matched" | "created" | "updated" | "unresolved";

export interface RecipientResolution {
    status: ContactStatus;
    email: string | null;
    reason: string | null;
}

const unresolved = (reason: string): RecipientResolution => ({
    status: "unresolved",
    email: null,
    reason,
});

export async function syncRecipient(
    contacts: ContactRepository,
    facts: MailFacts,
): Promise<RecipientResolution> {
    if (!facts.recipientName) return unresolved("수신자 이름을 찾지 못했다");

    let mentioned: EmailAddress | null = null;
    if (facts.mentionedEmail) {
        try {
            mentioned = EmailAddress.create(facts.mentionedEmail);
        } catch (error) {
            if (error instanceof DomainError) {
                return unresolved("음성에 나온 이메일 형식이 잘 못됐습니다.");
            }
            throw error;
        }
    }

    const found = await contacts.findByName(facts.recipientName);

    if (found.length > 1)
        return unresolved("같은 이름의 연락처가 여러 명입니다.");

    if (found.length === 0) {
        if (!mentioned) return unresolved("새 수신자의 이메일을 알 수 없다");

        await contacts.add(
            Contact.create(facts.recipientName, mentioned.value),
        );

        return {
            status: "created",
            email: mentioned.value,
            reason: null,
        };
    }

    const [contact] = found as [Contact];
    if (!mentioned || mentioned.equals(contact.email)) {
        return {
            status: "matched",
            email: contact.email.value,
            reason: null,
        };
    }

    if (facts.emailChangeRequested) {
        await contacts.changeEmail(contact, mentioned);
        return {
            status: "updated",
            email: mentioned.value,
            reason: null,
        };
    }

    return unresolved("주소록과 다른 이메일이 언급됐지만 변경 요청이 없다");
}
