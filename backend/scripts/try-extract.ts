// 3단계 1: 전사문 예시로 Luna 구조화 응답만 확인한다. (OPENAI_API_KEY 필요, 호출 비용 발생)
import { OpenAiMailWriter } from "../src/infrastructure/openai/openai-mail-writer.js";
import { SAMPLE_TRANSCRIPT } from "../test/fakes.js";

const writer = await OpenAiMailWriter.create(
    process.env.OPENAI_TEXT_MODEL ?? "gpt-6-luna",
);
const { facts, draft } = await writer.extract(SAMPLE_TRANSCRIPT);

console.log("facts", facts);
console.log("draft", {
    subject: draft.subject,
    deadline: draft.deadline,
});
console.log(draft.body);

const review = await writer.critique(SAMPLE_TRANSCRIPT, draft);
console.log("review", { score: review.score, feedback: review.feedback });
