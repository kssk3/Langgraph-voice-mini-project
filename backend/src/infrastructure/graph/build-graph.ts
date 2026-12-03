import {
    END,
    START,
    StateGraph,
    type BaseCheckpointSaver,
} from "@langchain/langgraph";
import { DraftReview } from "../../domain/draft-review.js";
import { decideNextStep } from "../../application/review-policy.js";
import { createNodes, type VoiceMailDeps } from "./nodes.js";
import {
    VoiceMailContext,
    VoiceMailState,
    type VoiceMailValues,
} from "./state.js";

function afterContacts(state: VoiceMailValues) {
    return state.recipient_email === null
        ? "hold_for_review"
        : "critique_draft";
}

function afterCritique(state: VoiceMailValues) {
    if (state.quality_score === null) throw new Error("검수 점수가 없다");
    const review = DraftReview.create(
        state.quality_score,
        state.feedback ?? "",
    );
    const step = decideNextStep(review, state.iteration_count);
    if (step === "send") return "send_email";
    if (step === "refine") return "refine_draft";
    return "hold_for_review";
}

// 1단계: 분기 없는 직선 그래프, 조건부 엣지는 2단계
export function buildVoiceMailGraph(
    deps: VoiceMailDeps,
    checkpointer?: BaseCheckpointSaver,
) {
    const nodes = createNodes(deps);
    return (
        new StateGraph(VoiceMailState, VoiceMailContext)
            // .addNode("process_audio", nodes.process_audio)
            // .addNode("sync_contacts", nodes.sync_contacts)
            // .addNode("critique_draft", nodes.critique_draft)
            // .addNode("send_email", nodes.send_email)
            // .addEdge(START, "process_audio")
            // .addEdge("process_audio", "sync_contacts")
            // .addEdge("sync_contacts", "critique_draft")
            // .addEdge("critique_draft", "send_email")
            // .addEdge("send_email", END)
            // .compile({ checkpointer });
            .addNode("process_audio", nodes.process_audio)
            .addNode("sync_contacts", nodes.sync_contacts)
            .addNode("critique_draft", nodes.critique_draft)
            .addNode("refine_draft", nodes.refine_draft)
            .addNode("send_email", nodes.send_email)
            .addNode("hold_for_review", nodes.hold_for_review)
            .addEdge(START, "process_audio")
            .addEdge("process_audio", "sync_contacts")
            .addConditionalEdges("sync_contacts", afterContacts, [
                "critique_draft",
                "hold_for_review",
            ])
            .addConditionalEdges("critique_draft", afterCritique, [
                "send_email",
                "refine_draft",
                "hold_for_review",
            ])
            .addEdge("refine_draft", "critique_draft")
            .addEdge("send_email", END)
            .addEdge("hold_for_review", END)
            .compile({ checkpointer })
    );
}

export type VoiceMailGraph = ReturnType<typeof buildVoiceMailGraph>;
