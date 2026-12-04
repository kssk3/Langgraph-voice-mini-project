import type { StateSnapshot } from "@langchain/langgraph";
import type { AudioInput, VoiceMailWorkflow } from "../../application/ports.js";
import type {
    CheckpointSummary,
    VoiceMailHistory,
    VoiceMailSummary,
} from "../../application/voice-mail-summary.js";
import type { VoiceMailGraph } from "./build-graph.js";
import type { VoiceMailValues } from "./state.js";

const configFor = (threadId: string) => ({
    configurable: { thread_id: threadId },
});

function toSummary(
    threadId: string,
    values: Partial<VoiceMailValues>,
): VoiceMailSummary {
    return {
        thread_id: threadId,
        status: values.status ?? "processing",
        transcript: values.transcript ?? null,
        recipient_name: values.recipient_name ?? null,
        recipient_email: values.recipient_email ?? null,
        subject: values.subject ?? null,
        body: values.body ?? null,
        deadline: values.deadline ?? null,
        quality_score: values.quality_score ?? null,
        feedback: values.feedback ?? null,
        iteration_count: values.iteration_count ?? 0,
        contact_status: values.contact_status ?? null,
        review_reason: values.review_reason ?? null,
    };
}

function toCheckpoint(snapshot: StateSnapshot): CheckpointSummary {
    const values = snapshot.values as Partial<VoiceMailValues>;
    const checkpointId = snapshot.config.configurable?.checkpoint_id;

    return {
        checkpoint_id: typeof checkpointId === "string" ? checkpointId : null,
        created_at: snapshot.createdAt ?? null,
        step: snapshot.metadata?.step ?? null,
        next: [...snapshot.next],
        quality_score: values.quality_score ?? null,
        iteration_count: values.iteration_count ?? 0,
        subject: values.subject ?? null,
        body: values.body ?? null,
    };
}

export class LangGraphVoiceMailWorkflow implements VoiceMailWorkflow {
    constructor(private readonly graph: VoiceMailGraph) {}

    async run(threadId: string, audio: AudioInput): Promise<VoiceMailSummary> {
        const values = await this.graph.invoke(
            {},
            { ...configFor(threadId), context: { threadId, audio } },
        );
        return toSummary(threadId, values);
    }

    async exists(threadId: string): Promise<boolean> {
        const snapshot = await this.graph.getState(configFor(threadId));
        return snapshot.createdAt !== undefined;
    }

    async history(threadId: string): Promise<VoiceMailHistory | null> {
        const latest = await this.graph.getState(configFor(threadId));
        if (latest.createdAt === undefined) return null;

        const checkpoints: CheckpointSummary[] = [];
        for await (const snapshot of this.graph.getStateHistory(
            configFor(threadId),
        )) {
            checkpoints.push(toCheckpoint(snapshot)); // 최신 체크포인트가 먼저 나온다.
        }

        const summary = toSummary(
            threadId,
            latest.values as Partial<VoiceMailValues>,
        );
        return {
            latest: summary,
            completed:
                latest.next.length === 0 && summary.status !== "processing",
            checkpoints,
        };
    }
}
