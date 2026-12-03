import { z } from "zod";

// 경계 ⑥과 같은 규칙: 환경 변수는 시작할 때 한 번 검증한다. 틀리면 도구를 열기 전에 멈춘다.
const ConfigSchema = z.object({
  BACKEND_BASE_URL: z.url({ message: "BACKEND_BASE_URL은 http(s) 주소여야 한다" }).default("http://127.0.0.1:4000"),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return ConfigSchema.parse(env);
}
