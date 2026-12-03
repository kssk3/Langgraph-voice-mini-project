import { z } from "zod";
import { InvalidCommandError } from "./errors.js";
import type { VoiceMailWorkflow } from "./ports.js";
import { ThreadIdSchema } from "./schemas.js";
import type { VoiceMailHistory } from "./voice-mail-summary.js";

export class GetVoiceMailHistory {
    constructor(private readonly workflow: VoiceMailWorkflow) {}

    // async로 선언해야 검증 실패도 throw가 아니라 거부된 Promise로 전달된다.
    async execute(threadId: string): Promise<VoiceMailHistory | null> {
        const parsed = ThreadIdSchema.safeParse(threadId);

        if (!parsed.success) {
            throw new InvalidCommandError("thread_id가 올바르지 않다", {
                threadId: z.flattenError(parsed.error).formErrors,
            });
        }
        return this.workflow.history(parsed.data);
    }
}
