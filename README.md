# 음성 비즈니스 메일 에이전트 (LangGraph TypeScript 미니 프로젝트)

짧은 한국어 음성 메모를 받아 **수신자·용건·마감 기한**을 뽑고, 주소록을 맞춘 뒤 메일 초안을 쓰는 에이전트입니다. 초안은 스스로 검수하고 보완해서 **모의 발송**합니다. 실제 메일은 보내지 않습니다.

> 예: "김민수 님께 12월 7일 오후 3시까지 회의 안건을 보내 달라고 요청해 줘" → 수신 주소, 제목·본문, 품질 점수, 보완 횟수, 모의 발송 결과

- 과제 명세: [PROJECT.md](PROJECT.md)
- 구현 계획(설계 결정, API 계약, 검증 시나리오): [PLAN.md](PLAN.md)
- 백엔드 단계별 로드맵: [backend/ROADMAP.md](backend/ROADMAP.md)
- 백엔드 손코딩 가이드(0~6단계): [backend/docs/handcoding/](backend/docs/handcoding/README.md)

## 전체 흐름

```mermaid
flowchart LR
  subgraph 클라이언트
    W[Next.js 화면<br/>frontend/]
    M[MCP 클라이언트<br/>Claude Code 등]
  end
  W -- "/api/voice-mail/*<br/>(Next.js 프록시)" --> B
  M -- stdio --> S[MCP 서버<br/>mcp-server/]
  S -- HTTP --> B[백엔드 REST API<br/>Fastify · 5단계 예정]
  B --> G[LangGraph 워크플로]
  G --> DB[(PostgreSQL<br/>체크포인트·주소록<br/>4단계 예정)]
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
| `2 → 3 → 3` | 보완 2회 후 `needs_review`(발송하지 않음) |

분기 규칙은 [`review-policy.ts`](backend/src/application/review-policy.ts)의 `decideNextStep` 한 곳에 모았고, `MAX_REFINEMENTS = 2`가 루프를 끝냅니다. 각 실행은 `thread_id`로 구분하며, 체크포인트 이력으로 어떤 노드가 어떤 값을 채웠는지 다시 볼 수 있습니다.

## 폴더 구조

```text
.
├── backend/        LangGraph 에이전트 (TypeScript, 4계층 DDD)
│   ├── src/domain/          값 객체: EmailAddress, EmailDraft, DraftReview, Contact
│   ├── src/application/     포트(인터페이스), 유스케이스, 검수 정책, Zod 스키마, 오류
│   ├── src/infrastructure/  graph/(상태·노드·그래프), memory/(메모리 주소록·모의 발송)
│   ├── src/presentation/    HTTP 계층 (5단계 예정)
│   ├── test/                테스트 대역(fakes)과 단계별 테스트
│   ├── scripts/run-fixed.ts 고정 데이터로 그래프를 한 번 돌려 보는 스크립트
│   └── docs/handcoding/     단계별 손코딩 가이드, 공통 오류 코드
├── frontend/       Next.js 16 화면 (업로드 → 결과·이력 조회, 샘플 음성 바로 실행)
├── mcp-server/     MCP stdio 서버 (도구 2개: 처리, 이력 조회)
├── compose.yaml    로컬 PostgreSQL 17
└── PLAN.md · PROJECT.md
```

## 현재 구현 상태 (2026-12-03)

| 영역 | 상태 | 확인 방법 |
| --- | --- | --- |
| 백엔드 0단계: 환경 | 완료 | `npm ls --workspaces --depth=0` |
| 백엔드 1단계: 도메인 + 직선 그래프 | 완료 | `npm test -w backend` (2개 통과) |
| 백엔드 2단계: 보완 루프 | **진행 중** — 노드·조건부 엣지·유스케이스 작성. `langgraph-voice-mail-workflow.ts`와 2단계 테스트는 아직 없음 | 타입체크 통과 |
| 백엔드 3~5단계: 실제 모델, PostgreSQL, REST API | 예정 | — |
| 프론트엔드 | 구현 완료 (백엔드 API 계약 기준) | `npm run typecheck -w frontend` |
| MCP 서버 | 구현 완료 (가짜 백엔드로 검증) | `npm test -w mcp-server` (10개 통과) |

백엔드 REST API(5단계)가 아직 없으므로, 지금은 화면과 MCP 서버를 실제 백엔드에 연결해 끝까지 돌릴 수 없습니다. 화면은 백엔드가 꺼져 있으면 `BACKEND_UNAVAILABLE` 안내를 보여 주고, MCP 서버는 테스트 안의 가짜 HTTP 백엔드로 계약을 검증합니다.

## 실행

Node.js 24(`.nvmrc`)와 npm 11이 필요합니다.

```bash
npm install
```

```bash
cp backend/.env.example backend/.env
```

```bash
cp frontend/.env.example frontend/.env.local
```

| 명령 | 하는 일 |
| --- | --- |
| `npm test -w backend` | 그래프를 테스트 대역으로 실행 (모델·DB 불필요) |
| `npx tsx backend/scripts/run-fixed.ts` | 고정 전사문으로 그래프를 한 번 돌려 결과 출력 |
| `npm run dev -w frontend` | 화면 실행 → http://127.0.0.1:3000 |
| `npm test -w mcp-server` | MCP 서버를 자식 프로세스로 띄워 stdio로 검증 |
| `docker compose up -d` | 4단계용 로컬 PostgreSQL (127.0.0.1:5433) |

MCP 클라이언트 등록 방법은 [mcp-server/README.md](mcp-server/README.md)에 있습니다.

## 비밀 값과 gitleaks

- API 키는 `backend/.env`, `frontend/.env.local`에만 넣습니다. 두 파일은 `.gitignore`로 빠지고, 저장소에는 빈 값의 `.env.example`만 올라갑니다.
- [`.gitleaks.toml`](.gitleaks.toml): gitleaks 기본 규칙에 `.env` 파일 커밋, 개인 메일 주소, 휴대전화 번호 검사를 더했습니다. `compose.yaml`의 로컬 전용 DB 비밀번호는 허용 목록에 있습니다.
- 커밋 전 검사: 클론한 뒤 한 번 아래 명령으로 훅을 켜면, 스테이징된 변경에 비밀 값이 있을 때 커밋이 막힙니다.

```bash
git config core.hooksPath .githooks
```

- 푸시·PR마다 GitHub Actions([`.github/workflows/gitleaks.yml`](.github/workflows/gitleaks.yml))가 전체 이력을 다시 검사합니다.
