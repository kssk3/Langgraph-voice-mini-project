import multipart from "@fastify/multipart";
import fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import {
    DuplicateThreadError,
    InvalidCommandError,
    ModelUnavailableError,
} from "../../application/errors.js";
import type { GetVoiceMailHistory } from "../../application/get-voice-mail-history.js";
import type { ProcessVoiceMail } from "../../application/process-voice-mail.js";
import { detectAudioFormat } from "./audio-format.js";
import { HttpError } from "./http-error.js";

export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;

export interface AppDeps {
    processVoiceMail: ProcessVoiceMail;
    getHistory: GetVoiceMailHistory;
}

// HTTP 계층은 "폼의 모양"만 본다: 두 필드가 있고 타입이 맞는가
// UUID 같은 규칙은 유스케이스가 본다
const ProcessFormSchema = z.object({
    thread_id: z.string({
        message: "thread_id 필드가 필요하다.",
    }),
    audio: z.instanceof(Buffer, { message: "audio 파일이 필요하다" }),
});

export function buildApp(
    deps: AppDeps,
    options: { logger?: boolean } = {},
): FastifyInstance {
    const app = fastify({
        logger: options.logger ?? false,
    });

    app.register(multipart, {
        limits: { fileSize: MAX_AUDIO_BYTES, files: 1 },
    });

    app.post("/v1/voice-mail/process", async (request) => {
        if (!request.isMultipart()) {
            throw new HttpError(
                "INVALID_FORM",
                "multipart/form-data가 필요하다",
            );
        }

        const raw: Record<string, unknown> = {};
        for await (const part of request.parts()) {
            if (part.type === "file" && part.fieldname === "audio") {
                // 한도를 넘으면 여기서 RequestFileTooLargeError
                raw.audio = await part.toBuffer();
            } else if (
                part.type === "field" &&
                part.fieldname === "thread_id"
            ) {
                raw.thread_id = part.value;
            } else if (part.type === "file") {
                // 이름이 다른 파일도 끝까지 읽어야 다음 파트로 넘어간다.
                // 읽지 않으면 순회가 끝나지 않아 요청이 응답 없이 멈춘다. 크기 한도는 그대로 적용된다.
                await part.toBuffer();
            }
        }

        const form = ProcessFormSchema.safeParse(raw);
        if (!form.success) {
            throw new HttpError(
                "INVALID_FORM",
                "폼 필드가 올바르지 않다",
                z.flattenError(form.error).fieldErrors,
            );
        }
        const format = detectAudioFormat(form.data.audio);
        if (!format)
            throw new HttpError("UNSUPPORTED_AUDIO", "WAV 또는 MP3만 처리한다");

        return deps.processVoiceMail.execute({
            threadId: form.data.thread_id,
            audio: { data: form.data.audio, format },
        });
    });

    app.get<{ Params: { threadId: string } }>(
        "/v1/voice-mail/:threadId/history",
        async (request) => {
            const history = await deps.getHistory.execute(
                request.params.threadId,
            );
            if (!history)
                throw new HttpError(
                    "THREAD_NOT_FOUND",
                    "저장된 실행 이력이 없다.",
                );
            return history;
        },
    );

    // 모든 오류 응답은 {code, message, fields? } 한 가지 모양이다.
    // 상태 코드는 ERROR_STATUS가 정한다.
    app.setErrorHandler((error, request, reply) => {
        const httpError = toHttpError(
            error,
            app.multipartErrors.RequestFileTooLargeError,
        );

        if (httpError.statusCode >= 500) request.log.error({ err: error });
        return reply.status(httpError.statusCode).send(httpError.toResponse());
    });

    return app;
}

// 계층마다 다른 오류를 공통 오류 코드 하나로 바꾸는 곳, 새 오류 종류는 여기에만 추가한다.
function toHttpError(
    error: unknown,
    FileTooLarge: new (...args: never[]) => Error,
): HttpError {
    if (error instanceof HttpError) return error;
    if (error instanceof InvalidCommandError) {
        // ZodError를 전역으로 400에 묶지 않는다.
        // 모델 응답 DB 행 검증 실패는 클라이언트 잘못이 아니기 때문이다.
        return new HttpError(
            "INVALID_REQUEST",
            error.message,
            error.fieldErrors,
        );
    }
    if (error instanceof FileTooLarge) {
        return new HttpError("AUDIO_TOO_LARGE", "파일은 5 MiB 이하여야 한다");
    }
    if (error instanceof DuplicateThreadError)
        return new HttpError("DUPLICATE_THREAD", error.message);
    if (error instanceof ModelUnavailableError)
        return new HttpError("MODEL_UNAVAILABLE", error.message);
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
        // Fastify가 직접 만든 요청 오류(잘못된 Content-Type 등)
        return new HttpError("BAD_REQUEST", (error as Error).message);
    }
    return new HttpError("INTERNAL", "처리 중 오류가 발생했다.");
}
