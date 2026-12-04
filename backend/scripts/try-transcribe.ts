// 3단계 ②: 내용을 아는 WAV/MP3 한 건을 Gemini로 전사한다. (GOOGLE_API_KEY 필요, 무료 등급 가능)
// 프로젝트 루트에서 실행: node --env-file=backend/.env --import tsx backend/scripts/try-transcribe.ts memo.wav
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import { GeminiTranscriber } from "../src/infrastructure/gemini/gemini-transcriber.js";

// 스크립트에 필요한 환경 변수만 검증한다. 전체 설정(config.ts)은 5단계에서 만든다.

const env = z
    .object({
        GOOGLE_API_KEY: z
            .string({ message: "backend/.env에 GOOGLE_API_KEY를 넣어야 한다" })
            .min(1, "backend/.env에 GOOGLE_API_KEY를 넣어야 한다"),
        GEMINI_AUDIO_MODEL: z.string().default("gemini-3.5-flash-lite"),
    })
    .parse(process.env);

const path = process.argv[2];
if (!path) throw new Error("오디오 파일 경로를 넘겨야 한다");

// 5단계에서는 파일 내용으로 형식을 확인한다.
const extension = extname(path).toLowerCase();
if (extension !== ".wav" && extension !== ".mp3") {
    throw new Error("WAV 또는 MP3 파일만 지원한다");
}
const format = extension === ".mp3" ? "mp3" : "wav";
const data = await readFile(path);

const transcriber = new GeminiTranscriber(
    env.GEMINI_AUDIO_MODEL,
    env.GOOGLE_API_KEY,
);
console.log(await transcriber.transcribe({ data, format }));
