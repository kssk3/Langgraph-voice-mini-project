import { HumanMessage } from "@langchain/core/messages";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import type { AudioInput, Transcriber } from "../../application/ports.js";
import { callModel } from "../call-model.js";

// Gemini 공식 문서의 MIME 타입. MP3는 audio/mp3로 보낸다.
const MIME_TYPE = { wav: "audio/wav", mp3: "audio/mp3" } as const;

export class GeminiTranscriber implements Transcriber {
    private readonly model: ChatGoogleGenerativeAI;

    constructor(modelName: string, apiKey: string) {
        this.model = new ChatGoogleGenerativeAI({
            model: modelName,
            apiKey,
            temperature: 0,
        });
    }

    async transcribe(audio: AudioInput): Promise<string> {
        // OpenAI 전사기와 같은 표준 contentBlocks를 쓴다.
        // 공급자별 형식(inlineData)은 LangChain이 바꿔 준다.
        const message = new HumanMessage({
            contentBlocks: [
                {
                    type: "text",
                    text: "이 한국어 음성을 들리는 그대로 전사해. 설명 없이 전사문만 출력해",
                },
                {
                    type: "audio",
                    data: Buffer.from(audio.data).toString("base64"),
                    mimeType: MIME_TYPE[audio.format],
                },
            ],
        });

        const response = await callModel("음성 전사(Gemini)", () =>
            this.model.invoke([message]),
        );
        const text = response.text.trim();
        if (text.length === 0) throw new Error("전사 결과가 비어 있다.");
        return text;
    }
}
