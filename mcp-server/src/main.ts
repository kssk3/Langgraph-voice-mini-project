import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { VoiceMailBackend } from "./backend-client.js";
import { loadConfig } from "./config.js";
import { createVoiceMailServer } from "./server.js";

// stdout은 JSON-RPC 통로다. 로그는 반드시 stderr(console.error)로만 쓴다.
const config = loadConfig();
const backend = new VoiceMailBackend(config.BACKEND_BASE_URL);

const handle = serveStdio(() => createVoiceMailServer(backend));
console.error(`voice-mail MCP 서버 시작 (backend: ${config.BACKEND_BASE_URL})`);

process.on("SIGINT", () => {
  void handle.close();
});
