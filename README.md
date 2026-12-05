# 음성 비즈니스 메일 에이전트 (LangGraph TypeScript 미니 프로젝트)

짧은 한국어 음성 메모에서 **수신자·용건·마감 기한**을 추출해 메일 초안을 검수하고, 기준을 통과한 초안을 **모의 발송**하는 학습 프로젝트입니다. 백엔드는 Fastify REST API, PostgreSQL 체크포인트·주소록, Gemini 전사, OpenAI 추출·검수·보완까지 구현돼 있습니다. 그래프는 고정 전사문과 테스트 대역으로도 실행할 수 있습니다.

> 예: "김민수 님께 12월 7일 오후 3시까지 회의 안건을 보내 달라고 요청해 줘" → 수신 주소, 제목·본문, 품질 점수, 보완 횟수, 모의 발송 결과

- 과제 명세: [PROJECT.md](PROJECT.md)
- 구현 계획(설계 결정, API 계약, 검증 시나리오): [PLAN.md](PLAN.md)
- 백엔드 단계별 로드맵: [backend/ROADMAP.md](backend/ROADMAP.md)
- 백엔드 손코딩 가이드(0~6단계): [backend/docs/handcoding/](backend/docs/handcoding/README.md)

## 전체 연결 구조

```mermaid
flowchart LR
  subgraph 클라이언트
    W[Next.js 화면<br/>frontend/]
    M[MCP 클라이언트<br/>Claude Code 등]
  end
  W -- "/api/voice-mail/*<br/>(Next.js 프록시)" --> B
  M -- stdio --> S[MCP 서버<br/>mcp-server/]
  S -- HTTP --> B[백엔드 REST API<br/>Fastify]
  B --> G[LangGraph 워크플로]
  G --> DB[(PostgreSQL<br/>체크포인트·주소록)]
```

화면과 MCP 서버는 모두 같은 HTTP 계약(`POST /v1/voice-mail/process`, `GET /v1/voice-mail/:threadId/history`)만 호출합니다. 그래서 검수·보완·발송 규칙이 백엔드 한 곳에만 있습니다.

### LangGraph 워크플로 (백엔드 핵심)

```mermaid
flowchart TD
  START([START]) --> A[process_audio<br/>음성 → 전사문·초안]
  A --> C[sync_contacts<br/>주소록 매칭·갱신]
  C -- 수신 주소 있음 --> R[critique_draft<br/>품질 점수 1~5]
  C -- 수신 주소 없음 --> H[hold_for_review<br/>검토 보류]
  R -- 4점 이상 --> S[send_email<br/>모의 발송]
  R -- "3점 이하 · 보완 2회 미만" --> F[refine_draft<br/>피드백으로 보완]
  F --> R
  R -- "3점 이하 · 보완 2회 소진" --> H
  S --> END([END])
  H --> END
```

| 경로(검수 점수) | 결과 |
| --- | --- |
| `4` | 보완 0회, 모의 발송 |
| `2 → 4` | 보완 1회, 모의 발송 |
| `2 → 3 → 4` | 보완 2회, 모의 발송 |
| `2 → 3 → 3` | 보완 2회 후 `needs_review`, 모의 발송 0건 |
| 수신 주소를 확인할 수 없음 | 초안 검수 전에 `needs_review`, 모의 발송 0건 |

[`review-policy.ts`](backend/src/application/review-policy.ts)의 `decideNextStep`은 검수 점수와 보완 횟수로 다음 노드를 결정합니다. 한 번의 실행에서 최초 초안과 최대 두 개의 보완본을 검수합니다.

[`LangGraphVoiceMailWorkflow`](backend/src/infrastructure/graph/langgraph-voice-mail-workflow.ts)는 실행 결과를 `VoiceMailSummary`로 바꾸고 `thread_id`별 이력을 제공합니다. 이력의 `latest`는 마지막 결과 요약이며, `checkpoints`는 최신순입니다. 2단계 테스트는 `MemorySaver`로 이력을 확인하고, 프로세스 재시작 후 조회는 4단계의 PostgreSQL 체크포인트로 확인합니다.

## 폴더 구조

```text
.
├── backend/        LangGraph 에이전트 (TypeScript, 4계층 DDD)
│   ├── src/domain/          값 객체: EmailAddress, EmailDraft, DraftReview, Contact
│   ├── src/application/     포트(인터페이스), 유스케이스, 검수 정책, Zod 스키마, 오류
│   ├── src/infrastructure/  graph/(상태·노드·그래프), memory/(메모리 주소록·모의 발송), gemini/·openai/(모델 어댑터), postgres/(주소록 저장소)
│   ├── src/presentation/    http/(Fastify 라우트·오류 코드·오디오 형식 판별)
│   ├── src/config.ts·main.ts 환경 변수 검증, 조립 지점(서버 진입점)
│   ├── test/                테스트 대역(fakes)과 단계별 테스트
│   ├── scripts/             고정 그래프(run-fixed), 실제 모델 실습(try-extract, try-transcribe)
│   └── docs/handcoding/     단계별 손코딩 가이드, 공통 오류 코드
├── frontend/       Next.js 16 화면과 API 프록시 (파일·샘플 음성 제출, 결과·이력 조회)
├── mcp-server/     MCP stdio 서버 (도구 2개: 처리, 이력 조회)
├── compose.yaml    로컬 PostgreSQL 17
└── PLAN.md · PROJECT.md
```

## 현재 구현 상태

| 영역 | 상태 | 확인 방법 |
| --- | --- | --- |
| 백엔드 0단계 · 개발 환경 | npm 워크스페이스 3개와 PostgreSQL Compose 설정 | `npm ls --workspaces --depth=0` |
| 백엔드 1단계 · 고정 입력 | 테스트 대역으로 수신자 매칭, 초안 검수, 모의 발송 재현 | `npm test -w backend` |
| 백엔드 2단계 · 보완 루프와 이력 | 조건부 분기, 보완 한도, 검토 보류, 메모리 체크포인트 이력 구현 | `npm test -w backend` |
| 백엔드 3단계 · 모델 | Gemini WAV/MP3 전사, OpenAI 추출·검수·보완 어댑터, 비교용 OpenAI 전사기 구현. 실제 호출로 전사·추출·검수·보완을 확인함(2026-12-05). 비교용 OpenAI 전사기는 실호출하지 않음 | [모델별 실습 스크립트](backend/docs/handcoding/03-real-model.md#확인하기), [백엔드 인계](backend/HANDOFF.md) |
| 백엔드 4단계 · PostgreSQL | `PostgresSaver` 체크포인트와 `contacts` 저장소. 재시작 후 같은 `thread_id` 이력과 저장된 연락처 재사용을 확인함 | `TEST_DATABASE_URL=… npm test -w backend` |
| 백엔드 5단계 · REST API | Fastify 업로드·이력 조회, 공통 오류 코드, 조립 지점(`main.ts`). 실제 서버·모델·PostgreSQL로 200·400·404·409·415 확인함 | `npm run dev -w backend`, [백엔드 인계](backend/HANDOFF.md) |
| 프론트엔드 | 업로드·샘플 실행·결과·이력 화면과 HTTP 프록시 구현 | `npm run typecheck -w frontend` |
| MCP 서버 | 처리·이력 도구 구현, 가짜 HTTP 백엔드와 stdio 통신 검증 | `npm test -w mcp-server` (10개) |

백엔드는 테스트(대역·PostgreSQL)와 실제 서버로 재현할 수 있습니다. 백엔드 연결에 실패하면 두 클라이언트는 `BACKEND_UNAVAILABLE` 오류를 표시합니다. 실제 백엔드를 켜기 전에 [백엔드 인계](backend/HANDOFF.md)의 "처음 실행할 때"를 읽어 주세요. 주소록이 비어 있으면 샘플 음성(`김민수`, 이메일 언급 없음)은 `needs_review`로 끝납니다.

### 남은 작업

1. **6단계 · 클라이언트 통합 검증**. Next.js와 MCP에서 같은 실제 백엔드로 음성 메모를 제출하고 결과와 이력을 조회합니다. 백엔드 쪽 요청·응답 예시와 한계는 [backend/HANDOFF.md](backend/HANDOFF.md)에 있습니다.
2. **확장 과제**. 저장소 장애 503(`STORAGE_UNAVAILABLE`), 매직 바이트와 MIME 교차 확인, 음성으로 말한 이메일 주소의 확인 단계([인계 문서의 한계](backend/HANDOFF.md#확인된-한계) 참고).

## 실행

Node.js 24(`.nvmrc`)와 npm 11을 사용합니다. 명령은 프로젝트 루트에서 실행합니다.

```bash
npm ci
```

고정 입력 데모와 테스트는 환경 파일, API 키, PostgreSQL 없이 실행할 수 있습니다. Next.js와 MCP는 기본 백엔드 주소 `http://127.0.0.1:4000`을 사용합니다. 주소 변경은 `BACKEND_BASE_URL`로 설정합니다.

| 명령 | 하는 일 |
| --- | --- |
| `npm test -w backend` | 그래프를 테스트 대역으로 실행 (모델·DB 불필요, PostgreSQL 테스트 2개는 건너뜀) |
| `TEST_DATABASE_URL=postgresql://voice_mail:voice_mail_local@127.0.0.1:5433/voice_mail_test npm test -w backend` | PostgreSQL 테스트까지 실행 (테스트 DB 생성 방법: [4단계 문서](backend/docs/handcoding/04-postgres.md#준비-테스트-전용-db)) |
| `npm run dev -w backend` | 백엔드 서버 실행 → http://127.0.0.1:4000 (`OPENAI_API_KEY`, `GOOGLE_API_KEY`, PostgreSQL 필요) |
| `node --import tsx backend/scripts/run-fixed.ts` | 기본 점수 `4`로 실행해 노드별 상태 변경과 모의 발송 출력 |
| `node --import tsx backend/scripts/run-fixed.ts 2,3,3` | 두 번 보완한 뒤 `hold_for_review`로 종료하는 흐름 출력 |
| `npm run typecheck --workspaces` | 백엔드·프런트엔드·MCP 타입 검사 |
| `npm run dev -w frontend` | 화면 실행 → http://127.0.0.1:3000 |
| `npm test -w mcp-server` | MCP 서버를 자식 프로세스로 띄워 stdio로 검증 |
| `docker compose up -d --wait postgres` | 4단계 실습용 PostgreSQL 시작 (127.0.0.1:5433) |

모델 실습에 필요한 키를 `backend/.env`에 설정한 뒤 프로젝트 루트에서 실행합니다. 첫 명령은 예시 전사문으로 추출과 검수를 호출하고, 둘째 명령은 저장소의 샘플 WAV를 Gemini에 전송합니다. 호출 비용은 사용하는 계정과 모델 설정에 따릅니다.

```bash
node --env-file=backend/.env --import tsx backend/scripts/try-extract.ts
node --env-file=backend/.env --import tsx backend/scripts/try-transcribe.ts frontend/public/sample-memo.wav
```

MCP 클라이언트 등록 방법은 [mcp-server/README.md](mcp-server/README.md)에 있습니다.

## 비밀 값과 gitleaks

- 모델 API 키는 3단계 실습에서 `backend/.env`에 둡니다. `frontend/.env.local`에는 필요할 때 `BACKEND_BASE_URL`을 설정합니다. 저장소의 [백엔드 예시](backend/.env.example)와 [프런트엔드 예시](frontend/.env.example)에는 공개 가능한 로컬 설정과 키 자리표시자가 들어 있습니다.
- [`.gitleaks.toml`](.gitleaks.toml): gitleaks 기본 규칙에 `.env` 파일 커밋, 개인 메일 주소, 휴대전화 번호 검사를 더했습니다. `compose.yaml`의 로컬 전용 DB 비밀번호는 허용 목록에 있습니다.
- 커밋 전 검사: 클론한 뒤 한 번 아래 명령으로 훅을 켜면, 스테이징된 변경에 비밀 값이 있을 때 커밋이 막힙니다.

```bash
git config core.hooksPath .githooks
```

- 푸시·PR마다 GitHub Actions([`.github/workflows/gitleaks.yml`](.github/workflows/gitleaks.yml))가 전체 이력을 다시 검사합니다.
