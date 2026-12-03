import type { MailSender, SentMail } from "../../application/ports.js";

// 명세: 실제 발송 대신 콘솔에 남긴다. 테스트에서는 sent 배열로 확인한다.
export class SimulatedMailSender implements MailSender {
    readonly sent: SentMail[] = [];

    constructor(private readonly log: (line: string) => void = console.log) {}

    async send(mail: SentMail): Promise<void> {
        this.sent.push(mail);
        this.log(
            `[simulated_sent] thread=${mail.threadId} to=${mail.to} subject=${mail.subject}`,
        );
    }
}
