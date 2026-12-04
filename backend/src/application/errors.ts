export class DuplicateThreadError extends Error {
    constructor(readonly threadId: string) {
        super(`이미 사용한 thread_id: ${threadId}`);
        this.name = "DuplicateThreadError";
    }
}

// 유스케이스 입력이 규칙을 어겼다. fieldErrors는 HTTP 400 응답에 그대로 싣는다.
export class InvalidCommandError extends Error {
    constructor(
        message: string,
        readonly fieldErrors: Record<string, string[] | undefined>,
    ) {
        super(message);
        this.name = "InvalidCommandError";
    }
}

export class ModelUnavailableError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "ModelUnavailableError";
    }
}
