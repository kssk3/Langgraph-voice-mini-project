import { z } from "zod";
import { DuplicateThreadError, InvalidCommandError } from "./errors.js";
import type { VoiceMailWorkflow } from "./ports.js";
import {
    ProcessVoiceMailCommandSchema,
    type ProcessVoiceMailCommand,
} from "./schemas.js";
import type { VoiceMailSummary } from "./voice-mail-summary.js";

export class ProcessVoiceMail {
    // 한 프로세스 안에서 처리 중인 ID. 재시작 후에는 저장된 이력(exists)으로 판단한다.
    private readonly inFlight = new Set<string>();

    constructor(private readonly workflow: VoiceMailWorkflow) {}

    async execute(command: ProcessVoiceMailCommand): Promise<VoiceMailSummary> {
        // 타입이 맞아도 런타임 값은 다를 수 있다(JS 호출자, MCP) 그래프를 부르기 전에 검사한다.
        const parsed = ProcessVoiceMailCommandSchema.safeParse(command);
        if (!parsed.success) {
            throw new InvalidCommandError(
                "처리 요청이 올바르지 않다",
                z.flattenError(parsed.error).fieldErrors,
            );
        }
        const { threadId, audio } = parsed.data;

        if (this.inFlight.has(threadId))
            throw new DuplicateThreadError(threadId);

        this.inFlight.add(threadId);
        try {
            if (await this.workflow.exists(threadId))
                throw new DuplicateThreadError(threadId);

            return await this.workflow.run(threadId, audio);
        } finally {
            this.inFlight.delete(threadId);
        }
    }
}
