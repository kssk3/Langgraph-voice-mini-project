import { z } from "zod";

// 유스케이스로 돌아오는 값의 규칙, HTTP든 향후 MCP든 같은 규칙을 통과해야 한다.
export const AudioFormatSchema = z.enum(["wav", "mp3"]);
export const ThreadIdSchema = z.uuid({ message: "thread_id는 UUID여야 한다" });

export const AudioInputSchema = z.object({
    data: z.custom<Uint8Array>(
        (value) => value instanceof Uint8Array && value.byteLength > 0,
        { message: "audio가 비어 있거나 바이트 배열이 아니다" },
    ),
    format: AudioFormatSchema,
});

export const ProcessVoiceMailCommandSchema = z.object({
    threadId: ThreadIdSchema,
    audio: AudioInputSchema,
});

export type ProcessVoiceMailCommand = z.infer<
    typeof ProcessVoiceMailCommandSchema
>;
