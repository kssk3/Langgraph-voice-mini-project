import { ModelUnavailableError } from "../application/errors.js";
import { DomainError } from "../domain/domain-error.js";

// OpenAI와 Gemini SDK 예외를 ModelUnavailableError로 바꾼다. HTTP 502 매핑은 5단계에서 연결한다.
export async function callModel<T>(
    label: string,
    call: () => Promise<T>,
): Promise<T> {
    try {
        return await call();
    } catch (error) {
        if (error instanceof DomainError) throw error;
        throw new ModelUnavailableError(`${label} 호출 실패`, { cause: error });
    }
}
