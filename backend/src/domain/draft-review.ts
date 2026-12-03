import { DomainError } from "./domain-error.js";

export const PASSING_SCORE = 4;

export class DraftReview {
    private constructor(
        readonly score: number,
        readonly feedback: string,
    ) {}

    static create(score: number, feedback: string): DraftReview {
        if (!Number.isInteger(score) || score < 1 || score > 5) {
            throw new DomainError(
                `검수 점수는 1 ~ 5 정수여야 합니다: ${score}`,
            );
        }

        return new DraftReview(score, feedback);
    }

    passes(): boolean {
        return this.score >= PASSING_SCORE;
    }
}
