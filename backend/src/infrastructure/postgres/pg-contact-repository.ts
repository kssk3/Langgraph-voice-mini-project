import type pg from "pg";
import { z } from "zod";
import type { ContactRepository } from "../../application/ports.js";
import { Contact } from "../../domain/contact.js";
import type { EmailAddress } from "../../domain/email-address.js";

const ContactRowsSchema = z.array(
    z.object({
        name: z.string(),
        email: z.string(),
    }),
);

export class PgContactRepository implements ContactRepository {
    constructor(private readonly pool: pg.Pool) {}

    async setup(): Promise<void> {
        await this.pool.query(`
        CREATE TABLE IF NOT EXISTS contacts(
            id BIGSERIAL PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (name, email)
        )    
        `);
    }

    async findByName(name: string): Promise<Contact[]> {
        const { rows } = await this.pool.query(
            "SELECT name, email FROM contacts WHERE name = $1 ORDER BY id",
            [name.trim()],
        );

        // 모양은 Zod로, 이메일 형식 같은 업무 규칙은 도메인 객체 생성으로 확인한다.
        return ContactRowsSchema.parse(rows).map((row) =>
            Contact.create(row.name, row.email),
        );
    }

    async add(contact: Contact): Promise<void> {
        // 노드가 재시도돼도 같은 연락처가 두 번 생기지 않는다.
        await this.pool.query(
            "INSERT INTO contacts (name, email) VALUES ($1, $2) ON CONFLICT (name, email) DO NOTHING",
            [contact.name, contact.email.value],
        );
    }

    async changeEmail(contact: Contact, email: EmailAddress): Promise<void> {
        await this.pool.query(
            "UPDATE contacts SET email = $3, updated_at = now() WHERE name = $1 AND email = $2",
            [contact.name, contact.email.value, email.value],
        );
    }
}
