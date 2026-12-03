# voice-mail MCP 서버

MCP 클라이언트(Claude Code, Claude Desktop, MCP Inspector 등)가 음성 메일 백엔드를 도구로 부를 수 있게 하는 **stdio** 서버입니다. 백엔드 코드를 직접 쓰지 않고, Next.js처럼 백엔드의 HTTP 계약(`backend/docs/handcoding/05-rest-api.md`)만 호출합니다. 그래서 주소록 갱신, 검수와 보완, 모의 발송 규칙이 화면과 똑같이 적용됩니다.

## 도구

| 도구 | 입력 | 하는 일 |
| --- | --- | --- |
| `get_voice_mail_history` | `thread_id` (UUID) | `GET /v1/voice-mail/:threadId/history` 결과를 그대로 돌려준다. 읽기 전용 |
| `process_voice_mail` | `audio_path` (절대 경로, .wav/.mp3, 5MB 이하), `thread_id` (필수, 호출자가 만든 새 UUID) | 파일을 읽어 `POST /v1/voice-mail/process`로 보낸다. 주소록에 연락처를 추가하거나 기존 이메일을 덮어쓸 수 있고 모델을 호출한다 |

오류는 예외가 아니라 `isError: true` 도구 결과로 돌아옵니다. 첫 줄은 `[코드] 메시지` 형식이며, 코드는 [공통 오류 코드](../backend/docs/handcoding/error-codes.md)와 같습니다. 이 서버에서만 만드는 코드는 `BACKEND_UNAVAILABLE`(백엔드 연결 실패) 하나입니다. `thread_id`를 필수로 둔 이유는 PLAN의 재시도 규칙 때문입니다. 호출자가 ID를 먼저 정해 두면, 타임아웃 등으로 응답을 잃어도 다시 처리하지 않고 그 ID로 `get_voice_mail_history`부터 조회할 수 있습니다. 서버가 ID를 만들면 응답과 함께 ID도 사라집니다.

## 실행

먼저 백엔드를 켭니다(`npm run dev -w backend`, 기본 `http://127.0.0.1:4000`).

```bash
npx @modelcontextprotocol/inspector npm run --silent start -w mcp-server
```

Claude Code에 등록하기(프로젝트 루트에서):

```bash
claude mcp add voice-mail --env BACKEND_BASE_URL=http://127.0.0.1:4000 -- npm run --silent --prefix "$PWD" start -w mcp-server
```

> `npm run`에는 꼭 `--silent`를 붙이세요. 붙이지 않으면 npm이 실행 안내 문구를 stdout에 찍는데, stdio MCP에서 stdout은 JSON-RPC 통로라서 클라이언트가 연결을 끊습니다. 같은 이유로 이 서버의 로그는 모두 stderr(`console.error`)로 나갑니다.

| 환경 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `BACKEND_BASE_URL` | `http://127.0.0.1:4000` | 백엔드 주소. 시작할 때 Zod로 검증한다 |

## 구조와 테스트

| 파일 | 역할 |
| --- | --- |
| `src/main.ts` | 환경 변수 검증 → `serveStdio`로 서버 시작 |
| `src/server.ts` | 도구 두 개 등록, 입력 Zod 스키마, 로컬 파일 검사 |
| `src/backend-client.ts` | 백엔드 HTTP 호출, 응답을 성공/공통 오류 형식으로 정규화 |
| `test/stdio-server.test.ts` | 가짜 백엔드 HTTP 서버 + 실제 stdio 자식 프로세스로 도구 목록, 이력 조회, 없는 ID, 잘못된 입력, 업로드, 백엔드 다운을 확인 |

```bash
npm test -w mcp-server
npm run typecheck -w mcp-server
```
