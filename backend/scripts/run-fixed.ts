// 1단계 관찰용: 고정 데이터로 그래프를 돌리며 노드마다 어떤 필드를 채웠는지 출력한다.
import { Contact } from "../src/domain/contact.js";
import { buildVoiceMailGraph } from "../src/infrastructure/graph/build-graph.js";
import { InMemoryContactRepository } from "../src/infrastructure/memory/in-memory-contact-repository.js";
import { SimulatedMailSender } from "../src/infrastructure/memory/simulated-mail-sender.js";
import {
    FixedTranscriber,
    SAMPLE_AUDIO,
    ScriptedMailWriter,
} from "../test/fakes.js";

// 예: npx tsx scripts/run-fixed.ts 2,3,3
const scores = (process.argv[2] ?? "4").split(",").map(Number);

const graph = buildVoiceMailGraph({
    transcriber: new FixedTranscriber(),
    writer: new ScriptedMailWriter(scores),
    contacts: new InMemoryContactRepository([
        Contact.create("김민수", "minsu@example.com"),
    ]),
    sender: new SimulatedMailSender(),
});

const stream = await graph.stream(
    {},
    {
        streamMode: "updates",
        context: { threadId: "local-demo", audio: SAMPLE_AUDIO },
    },
);
for await (const chunk of stream) {
    for (const [node, update] of Object.entries(chunk)) {
        console.log(`\n▶ ${node}`);
        console.log(update);
    }
}
