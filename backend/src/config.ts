import { z } from "zod";

const EnvSchema = z.object({
    HOST: z.string().default("127.0.0.1"),
    PORT: z.coerce.number().int().default(4000),
    DATABASE_URL: z.string().min(1),
    OPENAI_API_KEY: z
        .string({ message: "OPENAI_API_KEY를 backend/.env에 넣어야 한다" })
        .min(1, "OPENAI_API_KEY를 backend/.env에 넣어야 한다"),
    OPENAI_TEXT_MODEL: z.string().default("gpt-6-luna"),
    // 음성 전사는 Gemini가 맡는다. Google AI Studio에서 발급한 키.
    GOOGLE_API_KEY: z
        .string({ message: "GOOGLE_API_KEY를 backend/.env에 넣어야 한다" })
        .min(1, "GOOGLE_API_KEY를 backend/.env에 넣어야 한다"),
    GEMINI_AUDIO_MODEL: z.string().default("gemini-3.5-flash-lite"),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
    return EnvSchema.parse(env);
}
