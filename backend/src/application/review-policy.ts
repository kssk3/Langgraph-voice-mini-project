import type { DraftReview } from "../domain/draft-review.js";

export const MAX_REFINEMENTS = 2;

export type NextStep = "send" | "refine" | "needs_review";

// 명세 3의 분기를 한 곳에 모은다. 기본안: 2회 보완 후에도 미달이면 발송하지 않는다.
export function decideNextStep(
    review: DraftReview,
    iterationCount: number,
): NextStep {
    if (review.passes()) return "send";
    if (iterationCount < MAX_REFINEMENTS) return "refine";
    return "needs_review";
}
