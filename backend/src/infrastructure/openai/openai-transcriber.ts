import { HumanMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { callModel } from "../call-model.js";
import type { AudioInput, Transcriber } from "../../application/ports.js";

// LangChain은 mimeType의 "/" 뒤를 OpenAI format으로 쓴다. "audio/mpeg"이면 wav로 잘못 보내므로 mp3로 고정한다.
const MIME_TYPE = { wav: "audio/wav", mp3: "audio/mp3" } as const;

export class OpenAiTranscriber implements Transcriber {
    private readonly model: ChatOpenAI;

    constructor(modelName: string) {
        // input_audio는 Chat Completions 경로에서 보낸다. 출력은 텍스트만 받는다.
        this.model = new ChatOpenAI({
            model: modelName,
            modalities: ["text"],
            temperature: 0,
        });
    }

    async transcribe(audio: AudioInput): Promise<string> {
        // content가 아니라 contentBlocks에 넣어야 LangChain이 OpenAI input_audio 형식으로 변환한다.
        const message = new HumanMessage({
            contentBlocks: [
                {
                    type: "text",
                    text: "이 한국어 음성을 들리는 그대로 전사해. 설명 없이 전사문만 출력해.",
                },
                {
                    type: "audio",
                    data: Buffer.from(audio.data).toString("base64"),
                    mimeType: MIME_TYPE[audio.format],
                },
            ],
        });
        const response = await callModel("음성 전사", () =>
            this.model.invoke([message]),
        );
        const text = response.text.trim();
        if (text.length === 0) throw new Error("전사 결과가 비어 있다");
        return text;
    }
}
