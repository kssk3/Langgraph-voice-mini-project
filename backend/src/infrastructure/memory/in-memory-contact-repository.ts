import type { ContactRepository } from "../../application/ports.js";
import type { Contact } from "../../domain/contact.js";
import type { EmailAddress } from "../../domain/email-address.js";

export class InMemoryContactRepository implements ContactRepository {
    private contacts: Contact[];

    constructor(initial: Contact[] = []) {
        this.contacts = [...initial];
    }

    async findByName(name: string): Promise<Contact[]> {
        return this.contacts.filter((contact) => contact.name === name.trim());
    }

    async add(contact: Contact): Promise<void> {
        const exists = this.contacts.some(
            (saved) =>
                saved.name === contact.name &&
                saved.email.equals(contact.email),
        );

        if (!exists) this.contacts.push(contact);
    }
    
    async changeEmail(contact: Contact, email: EmailAddress): Promise<void> {
        this.contacts = this.contacts.map((saved) =>
            saved === contact ? saved.withEmail(email) : saved,
        );
    }

    all(): readonly Contact[] {
        return this.contacts;
    }
}
