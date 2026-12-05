import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { GetVoiceMailHistory } from "./application/get-voice-mail-history.js";
import { ProcessVoiceMail } from "./application/process-voice-mail.js";
import { loadConfig } from "./config.js";
import { GeminiTranscriber } from "./infrastructure/gemini/gemini-transcriber.js";
import { buildVoiceMailGraph } from "./infrastructure/graph/build-graph.js";
import { LangGraphVoiceMailWorkflow } from "./infrastructure/graph/langgraph-voice-mail-workflow.js";
import { SimulatedMailSender } from "./infrastructure/memory/simulated-mail-sender.js";
import { OpenAiMailWriter } from "./infrastructure/openai/openai-mail-writer.js";
import { createPool } from "./infrastructure/postgres/create-pool.js";
import { PgContactRepository } from "./infrastructure/postgres/pg-contact-repository.js";
import { buildApp } from "./presentation/http/app.js";

// 조립 지점(composition root): 실제 구현을 여기서만 생성해 주입한다.
const config = loadConfig();
const pool = createPool(config.DATABASE_URL, (error) => {
    // 놀고 있던 연결이 끊긴 경우. 다음 요청에서 풀이 새 연결을 만든다.
    console.error("PostgreSQL 유휴 연결 오류:", error.message);
});

const checkpointer = new PostgresSaver(pool);
await checkpointer.setup();

const contacts = new PgContactRepository(pool);
await contacts.setup();

const graph = buildVoiceMailGraph(
    {
        // 전사는 Gemini, 추출 검수 보완은 OpenAI, 포트가 같아서 공급자를 섞어도 그래프는 모른다.
        transcriber: new GeminiTranscriber(
            config.GEMINI_AUDIO_MODEL,
            config.GOOGLE_API_KEY,
        ),

        writer: await OpenAiMailWriter.create(config.OPENAI_TEXT_MODEL),
        contacts,
        sender: new SimulatedMailSender(),
    },
    checkpointer,
);

const workflow = new LangGraphVoiceMailWorkflow(graph);

const app = buildApp(
    {
        processVoiceMail: new ProcessVoiceMail(workflow),
        getHistory: new GetVoiceMailHistory(workflow),
    },
    { logger: true },
);

app.addHook("onClose", async () => {
    await pool.end(); // 체크포인터와 주소록이 같은 풀을 쓰므로 한 번만 닫는다.
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
        void app.close().then(() => process.exit(0));
    });
}

await app.listen({ host: config.HOST, port: config.PORT });
