import {
    ERROR_STATUS,
    type ErrorCode,
    type ErrorResponse,
} from "./error-codes.js";

export class HttpError extends Error {
    constructor(
        readonly code: ErrorCode,
        message: string,
        readonly fields?: ErrorResponse["fields"],
    ) {
        super(message);
    }

    get statusCode(): number {
        return ERROR_STATUS[this.code];
    }

    toResponse(): ErrorResponse {
        return {
            code: this.code,
            message: this.message,
            fields: this.fields,
        };
    }
}
