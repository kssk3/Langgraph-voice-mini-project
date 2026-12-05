# 음성 비즈니스 메일 에이전트 구현 계획

**1인 학습 프로젝트.** [PROJECT.md](./PROJECT.md)를 과제 명세로 사용하고, 프로젝트 소유자가 TypeScript 백엔드를 손코딩한다. 고정 그래프, 모델 어댑터, PostgreSQL·Fastify 조립, Next.js 화면과 독립 모듈 `mcp-server/`(stdio)를 작성했다. 실제 모델·서버·PostgreSQL 검증은 마쳤고([backend/HANDOFF.md](./backend/HANDOFF.md)), 두 클라이언트와의 통합 검증이 남아 있다. 구현 현황과 재현 명령은 [README](./README.md#현재-구현-상태)에서 확인할 수 있다.

## 목표와 첫 실습

사용자는 짧은 한국어 음성 메모에서 수신자, 용건, 마감 기한이 정확히 반영된 메일 초안을 확인할 수 있다. 예를 들어 ‘김민수 님께 12월 7일 오후 3시까지 회의 안건을 보내 달라고 요청해 줘’라고 녹음한 뒤 주소록 매칭, 메일의 제목·본문, 품질 점수와 모의 발송 결과를 조회한다. 첫 범위는 실행당 녹음 한 건과 수신자 한 명이다. 발송 노드는 명세 §4의 구현 범위에 따라 로컬 로그와 `simulated_sent` 상태를 남긴다.

첫 실습은 전사문 예시 하나, 메모리 주소록의 기존 연락처 하나, 검수 점수 4점으로 시작한다. 터미널에서 그래프를 실행해 수신 주소, 제목·본문, 마감 기한, 보완 횟수 0회, 모의 발송 한 건을 확인한다. 그다음 점수 3점 이하를 넣어 분기와 상태 변화를 확인한 뒤 실제 모델과 DB를 붙인다.

## 명세를 TypeScript로 옮길 때의 결정

| 항목 | 적용 방식 |
| --- | --- |
| 실행 환경 | Node.js 24 LTS, npm 워크스페이스, TypeScript strict 모드를 쓴다. 루트 `package-lock.json` 하나로 의존성을 재현한다. [Node.js 릴리스](https://nodejs.org/en/about/previous-releases) · [npm 워크스페이스](https://docs.npmjs.com/cli/v11/using-npm/workspaces/) |
| 그래프와 검증 | Python의 `TypedDict`와 `ainvoke`에 대응해 `StateSchema`와 Zod, `StateGraph`, `addConditionalEdges`, 비동기 `invoke`를 사용한다. 타입은 코드에서 검사하고, 업로드·모델 응답은 런타임에 검사한다. [LangGraph JavaScript Graph API](https://docs.langchain.com/oss/javascript/langgraph/graph-api) |
| 텍스트 모델 | `langchain`의 `initChatModel`과 `@langchain/openai`를 사용한다. `gpt-6-luna`가 엔티티 추출·초안 작성·검수·보완을 맡는다. Responses API 경로에서 작은 스키마로 Structured Outputs를 먼저 확인한다. [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) · [LangChain 모델 초기화](https://docs.langchain.com/oss/javascript/langchain/models#initialize-a-model) |
| 네이티브 오디오 | Luna의 입력은 텍스트·이미지다. 명세의 네이티브 오디오 입력 실습을 유지하기 위해, 음성 전사는 Google `gemini-3.5-flash-lite`에 WAV/MP3를 인라인으로 보내는 안을 사용한다(2026-12-03 결정). 무료 등급에서 오디오 입력이 가능하며, 무료 등급의 입력은 Google 제품 개선에 사용되므로 실습 녹음에는 가상의 이름·주소를 쓴다. 인라인 요청은 20 MB 미만이어야 하며 API의 5 MiB 한도 안에 들어간다. 전사기는 `@langchain/google-genai`의 `ChatGoogleGenerativeAI`로 구현한 `GeminiTranscriber`이며, 같은 `Transcriber` 포트의 OpenAI `gpt-audio-1.5` 구현은 비교용 선택 항목으로 둔다. Luna만 호출하는 실습은 전사문 예시로 시작한다. [Gemini 오디오 이해](https://ai.google.dev/gemini-api/docs/audio) · [Gemini 모델 목록](https://ai.google.dev/gemini-api/docs/models) · [Gemini API 가격·무료 등급](https://ai.google.dev/gemini-api/docs/pricing) · [LangChain Google GenAI 연동](https://docs.langchain.com/oss/javascript/integrations/chat/google_generative_ai) |
| 실행 이력과 주소록 | 먼저 `MemorySaver`로 상태 흐름을 익힌다. 이후 Python `AsyncPostgresSaver`에 대응하는 JS `PostgresSaver`로 체크포인트를 남긴다. 애플리케이션 주소록은 `pg`로 관리하는 별도 `contacts` 테이블에 저장한다. [PostgresSaver JavaScript 레퍼런스](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint-postgres/index/PostgresSaver) |
| API와 화면 | FastAPI를 Fastify 5로, Jinja2를 Next.js App Router로 옮긴다. 터미널 실습에서는 로컬 파일을 읽어 그래프에 전달한다. HTTP에서는 `@fastify/multipart`로 파일 내용과 `thread_id`를 받는다. [Fastify v5 가이드](https://fastify.dev/docs/latest/Guides/Migration-Guide-V5/) · [Next.js TypeScript 설정](https://nextjs.org/docs/app/api-reference/config/typescript) |
| 보완 한도 | 현재 `decideNextStep`은 4점 이상이면 모의 발송하고, 두 번 보완 후에도 3점 이하라면 `needs_review`에 초안과 피드백을 보존한다. 명세 §4의 분기식은 두 번 보완하면 발송 노드로 이동하지만, 같은 절의 발송 노드 설명은 품질 기준 통과를 요구한다. 현재 구현은 발송 노드의 품질 기준을 따른다. |

## 모듈과 호출 경계

| 경로 | 책임과 실행 환경 |
| --- | --- |
| `backend/` | 음성 메일 유스케이스, LangGraph, 주소록, 모의 발송, 실행 이력 API를 맡는다. Node.js ESM과 `NodeNext`를 사용한다. HTTP 서버의 로컬 기본 주소는 `127.0.0.1:4000`이다. |
| `frontend/` | Next.js App Router에서 업로드, 처리 상태, 결과 및 이력을 보여 준다. TypeScript의 `Bundler` 해석을 사용한다. 로컬 포트는 `3000`이며, Next.js 서버에서 `BACKEND_BASE_URL`로 백엔드에 접근한다. |
| `mcp-server/` | MCP 클라이언트의 도구 호출을 받는 독립 stdio 프로세스다. `get_voice_mail_history`는 `thread_id`를 백엔드 GET 요청으로, `process_voice_mail`은 로컬 절대 경로의 WAV/MP3와 호출자가 만든 `thread_id`(필수)를 같은 POST API의 multipart 요청으로 바꾼다. 사용법은 [mcp-server/README.md](./mcp-server/README.md). |
| `compose.yaml` | PostgreSQL 17을 `127.0.0.1:5433`에서 제공한다. 컨테이너 내부 포트는 `5432`이며, 이름 있는 볼륨에 주소록과 실행 이력을 보존한다. |

```mermaid
flowchart LR
    Web[Next.js 화면] -->|HTTP| API[Fastify API]
    Host[MCP 클라이언트] -->|stdio 도구 호출| MCP[MCP 서버]
    MCP -->|HTTP| API
    API --> App[음성 메일 유스케이스]
    App --> Graph[LangGraph 실행]
    Graph --> DB[(PostgreSQL)]
    Graph --> Model[OpenAI 텍스트]
    Graph --> Audio[Gemini 음성 전사]
```

Next.js와 MCP 서버는 백엔드의 HTTP 계약을 소비한다. 주소록 변경, 검수와 보완, 모의 발송 정책은 두 경로 모두 같은 유스케이스에서 적용된다. `mcp-server/`는 npm 워크스페이스로 등록되어 자체 SDK 의존성(`@modelcontextprotocol/server` v2), 진입점, `BACKEND_BASE_URL`을 둔다. 로컬 클라이언트가 시작하는 프로세스는 `stdio`로 검증한다. 음성 파일 전달 계약은 **로컬 절대 경로**다. stdio 서버는 클라이언트와 같은 컴퓨터에서 돌기 때문이다. 확장자와 5 MiB 한도는 보내기 전에 확인하고, 형식 판별은 백엔드의 매직 바이트 검사에 맡긴다. 원격 HTTP 접속이 요구될 때 Streamable HTTP와 접근 제어를 검토한다. 첫 수용 사례는 클라이언트의 도구 목록 확인, 존재하는 `thread_id`의 이력 조회, 없는 ID의 오류 전달이다. [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/v2/) · [로컬 stdio 서버](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio)

## 백엔드 4계층과 DDD 적용 범위

| 계층 | 맡는 일 | 첫 손코딩에서 확인할 점 |
| --- | --- | --- |
| `src/presentation/` | Fastify 라우트, 업로드·요청 DTO 검증, 유스케이스 결과를 HTTP 응답과 상태 코드로 변환한다. | 파일 크기·포맷 때문에 거절한 요청은 그래프를 호출하지 않는다. |
| `src/application/` | 음성 메일 처리와 이력 조회 유스케이스를 조율한다. 모델, 주소록 저장소, 워크플로 실행·이력, 모의 발송에 필요한 의존성을 정의한다. 최대 보완 횟수처럼 실행 순서를 정하는 정책을 맡는다. | 테스트 대역으로 실제 API나 DB 없이 한 건의 메일 처리와 2회 보완 한도를 확인할 수 있다. |
| `src/domain/` | `Contact`, `EmailAddress`, `EmailDraft`, `DraftReview`처럼 메일 업무의 의미가 있는 객체와 규칙을 표현한다. `EmailAddress`는 형식이 유효한 주소를 담고, `EmailDraft`는 제목·본문을 보완하면서 확정된 수신자와 원문에 있는 기한을 보존한다. 도메인 정책이 발송 가능 여부에 필요한 수신자와 품질 조건을 판정한다. | 주소 형식 또는 품질 점수 범위가 잘못되면 객체를 만들 수 없다. 초안을 보완해도 이미 확정된 수신자는 바뀌지 않는다. |
| `src/infrastructure/` | OpenAI·Gemini 호출, LangGraph 실행과 상태 스키마, PostgreSQL 체크포인터·연락처 저장소, 모의 발송 로그를 구현한다. 그래프 노드는 체크포인트용 값을 유스케이스나 도메인 입력으로 변환하고, 처리 결과를 부분 상태로 돌려준다. | `EmailDraft` 객체와 저장용 `VoiceMailState`를 연결하는 과정에서 주소, 기한, 점수, 상태가 손실되지 않는다. |

코드 의존성은 `presentation → application → domain`이다. `infrastructure`는 애플리케이션이 정의한 인터페이스를 구현하고 필요한 도메인 타입을 사용한다. 향후 `src/main.ts`에서 실제 저장소·모델·그래프를 생성하고 생성자로 유스케이스에 주입한다. HTTP DTO, 도메인 객체, LangGraph 체크포인트는 각자의 변경 이유가 있으므로 경계에서 변환한다. 예를 들어 Next.js가 보내는 `thread_id`와 파일은 HTTP 요청의 일부이고, `EmailDraft`는 메일의 업무 상태이며, 체크포인트는 다시 읽을 수 있는 직렬화된 실행 기록이다.

요청 한 건은 업로드 검증 → 처리 유스케이스 → LangGraph 오디오·추출 노드 → 주소록 동기화 → 초안 검수·보완 → 모의 발송 결과의 순서로 흐른다. 처리 유스케이스는 그래프를 한 번 실행하고, 각 노드는 맡은 단계의 연산만 호출한다. 객체지향 설계는 주소 유효성, 확정 수신자 유지, 품질 판정 등 데이터와 규칙이 함께 바뀌는 곳에 우선 적용한다. 저장소·모델처럼 다른 구현이나 테스트 대역이 필요한 경계에 인터페이스를 둔다.

## LangGraph 노드와 상태

```mermaid
flowchart TD
    Start([START]) --> Audio[음성 전사와 엔티티 추출]
    Audio --> Contacts[주소록 조회와 동기화]
    Contacts -->|수신자 확정| Critic[초안 품질 검수]
    Contacts -->|수신자 미확정| Review[검토 보류]
    Critic -->|4점 이상| Send[모의 발송]
    Critic -->|3점 이하이며 보완 2회 미만| Refine[초안 보완]
    Refine --> Critic
    Critic -->|두 번 보완 후에도 3점 이하| Review
    Send --> End([END])
    Review --> End
```

| 노드 | 입력과 관찰 가능한 결과 |
| --- | --- |
| `process_audio` | 실행 컨텍스트로 받은 오디오를 전사한다. Luna는 전사문을 읽어 수신자 이름·명시된 주소, 용건, 마감 기한 문구를 추출하고 제목·본문을 작성한다. 추출 결과는 Zod로 검증하고 누락된 사실에는 `null`을 사용한다. |
| `sync_contacts` | 기존 연락처를 한 명으로 특정하면 주소를 연결한다. 새 연락처는 유효한 이메일을 음성으로 명시한 경우에 등록한다. 특정 가능한 연락처에 대한 명시적 변경 요청은 주소를 갱신한다. 동명이인, 변경 요청이 없는 상충 주소, 이메일을 알 수 없는 새 수신자는 `needs_review`로 종료한다. 회사 이메일 규칙으로 주소를 만드는 방식은 실제 규칙을 확보한 후 결정한다. |
| `critique_draft` | 공손함, 요청의 명확성, 마감 기한을 원문과 비교해 1~5점 정수와 피드백을 저장한다. 기한이 빠졌거나 바뀌었으면 3점 이하로 제한한다. 원문에서 날짜를 확정하기 어려우면 음성에 나온 기한 문구를 보존한다. |
| `refine_draft` | 기존 초안, 피드백, 원문에서 추출한 사실을 사용해 제목·본문을 보완한다. 성공한 보완마다 `iteration_count`를 1 증가시키고, 확정된 수신자와 원문 사실을 보존한다. |
| `send_email` | 확정 수신자와 품질 조건을 확인한 뒤 `thread_id`를 포함한 모의 발송 이벤트 한 건과 `simulated_sent` 결과를 남긴다. |

`iteration_count`는 0에서 시작한다. 초안 1회와 보완본 최대 2회를 평가한다. 마지막 평가에서도 4점에 도달하면 모의 발송한다. 기본안에서 끝까지 3점 이하면 최종 초안과 피드백을 `needs_review`로 보존한다.

`VoiceMailState`에는 전사문, 추출한 사실, 확정 수신자, 초안, 점수·피드백, 보완 횟수, 연락처 처리 결과와 실행 상태를 담는다. 오디오 바이트와 SDK·DB 연결 객체는 실행 컨텍스트에 둔다. 체크포인트 이력과 현재 주소록은 역할이 다르다. 검수 전에 저장된 주소록 변경은 메일이 검토 보류돼도 남을 수 있고, 과거 이력에는 그 실행 당시의 변경 결과를 기록한다. 주소록 저장은 동일한 변경이 중복 적용되지 않게 한다.

## 로컬 환경

초기 환경 점검에서는 Node.js `24.21.0`과 npm `11.19.0`으로 의존성을 설치했다. TypeScript `5.9.3`과 Fastify·multipart 로드를 확인했다. 당시 PostgreSQL `17.12`가 `healthy` 상태였으며 `backend/.env`의 접속 URL로 `SELECT 1`에 성공했다. 현재 워크스페이스는 `backend`, `frontend`, `mcp-server` 세 개다. 실제 모델 응답, 체크포인트 저장, 클라이언트와 백엔드 간 요청은 각각의 연동 단계에서 검증한다.

| 설정 | 사용 방법 |
| --- | --- |
| Node.js와 npm | 루트의 `.nvmrc`로 Node.js 24를 선택한다. 의존성 재설치 시 루트에서 `npm ci`를 사용한다. |
| 백엔드 환경 변수 | `backend/.env.example`을 `backend/.env`의 기준으로 사용한다. `DATABASE_URL`, `HOST`, `PORT`, `OPENAI_TEXT_MODEL`, `GEMINI_AUDIO_MODEL`이 설정에 대응한다. 실제 모델을 붙이는 단계에서 자신의 `OPENAI_API_KEY`(텍스트)와 Google AI Studio에서 발급한 `GOOGLE_API_KEY`(음성)를 로컬 파일에 넣는다. |
| 프론트엔드 환경 변수 | `frontend/.env.example`을 `frontend/.env.local`의 기준으로 사용한다. `BACKEND_BASE_URL`은 Next.js 서버에서 사용하며, OpenAI·Google 키는 백엔드에만 둔다. |
| PostgreSQL | 루트에서 `docker compose up -d --wait postgres`로 실행하고 `docker compose ps`에서 상태를 확인한다. 체크포인트 테이블은 백엔드가 `PostgresSaver.setup()`을 호출할 때, 주소록 테이블은 주소록 구현 단계에서 생성한다. |
| 모듈 실행 | `npm run dev -w frontend`로 화면을 열고, `npm test -w mcp-server`로 가짜 HTTP 백엔드와 stdio 도구 호출을 확인한다. `npm run dev -w backend`는 `backend/src/main.ts`의 서버를 띄운다(모델 키와 PostgreSQL 필요). 세 모듈의 타입 검사는 `npm run typecheck --workspaces`로 실행한다. |

## 백엔드 구현 로드맵

환경 확인, 고정 데이터 실습, 모델·DB 연결, REST API 검증, Next.js 인계까지의 단계와 완료 기준은 [백엔드 구현 로드맵](./backend/ROADMAP.md)에서 관리한다.

## API 계약과 Next.js 인계

| 요청 | 계약 초안 |
| --- | --- |
| `POST /v1/voice-mail/process` | Multipart 폼의 `audio`에 WAV 또는 MP3 한 건, `thread_id`에 클라이언트가 만든 새 UUID를 받는다. 초기 파일 한도는 5 MiB다. 그래프 실행을 기다린 뒤 `simulated_sent` 또는 `needs_review` 요약을 HTTP 200으로 반환한다. [Gemini 지원 오디오 형식](https://ai.google.dev/gemini-api/docs/audio) |
| `GET /v1/voice-mail/{thread_id}/history` | `getState`와 비동기 이터러블인 `getStateHistory`로 최신 상태와 최신순 체크포인트 요약을 반환한다. 체크포인트 ID, 시간, 점수, 보완 횟수, 당시 초안을 조회할 수 있게 한다. 저장된 스레드가 없으면 404를 반환하고, 중단된 실행의 부분 상태는 완료 결과와 구별한다. 초기 범위에서 자동 재개는 보류한다. |

응답 요약에는 `thread_id`, `status`, 전사문, 수신자 이름과 확인된 이메일, 제목·본문, 마감 기한 문구, 점수·피드백, `iteration_count`, 연락처 처리 결과(`matched`, `created`, `updated`, `unresolved`)와 보류 사유를 담는다. 부분 상태에서 아직 없는 값은 `null`로 표시한다. 오류는 `{ code, message, fields? }` 한 가지 모양이며 클라이언트는 `code`로 분기한다. 코드와 상태는 `INVALID_FORM`·`INVALID_REQUEST`·`BAD_REQUEST` 400, `THREAD_NOT_FOUND` 404, `DUPLICATE_THREAD` 409, `AUDIO_TOO_LARGE` 413, `UNSUPPORTED_AUDIO` 415, `INTERNAL` 500, `MODEL_UNAVAILABLE` 502이고, 저장소 가용성 실패 503(`STORAGE_UNAVAILABLE`)은 후속으로 추가한다. 전체 표와 화면 처리 기준은 [공통 오류 코드](./backend/docs/handcoding/error-codes.md)에 둔다. 단일 백엔드 프로세스에서 처리 중인 ID를 예약하고 재시작 후에는 저장된 이력으로 재사용을 판단한다. POST 응답을 받지 못하면 같은 ID의 이력부터 조회한다.

- **인계 입력.** 검증한 백엔드 버전과 실행·초기화 방법, 기본 URL, 안전한 예시 WAV, 성공·보류·오류의 요청과 응답 예시를 전달한다.
- **첫 화면.** 파일을 선택하고 처리 중 상태를 확인한 뒤, 수신자·초안·기한·검수 점수와 처리 결과를 읽을 수 있게 한다. 보류는 사유와 마지막 초안을 함께 보여 주고, 새로고침 후에도 `thread_id`로 이력을 다시 읽을 수 있게 한다. 필요시 Next.js 서버를 같은 출처에서 호출되는 프록시로 사용한다. 브라우저 녹음은 지원 포맷 또는 변환 방식을 정한 후 다룬다.
- **인계 검증.** 실제 백엔드에 연결해 업로드 성공, 모의 발송, 검토 보류, 잘못된 파일 또는 의존성 오류, 새로고침 후 이력 조회를 보여 준다. 문제가 생기면 실패 입력, 실제 응답과 백엔드 버전을 함께 남긴다.

## 검증 시나리오

| 확인 대상 | 기대 결과 | 증거 |
| --- | --- | --- |
| 명시된 기한과 기존 주소록, 점수 `4` | 기한과 수신자가 일치하고 보완 없이 모의 발송 이벤트가 한 건이다. | 고정 응답 그래프 실행 |
| `2 → 4`, `2 → 3 → 4`, `2 → 3 → 3` | 첫 두 사례는 각각 1회와 2회 보완 뒤 모의 발송한다. 마지막은 기본안에서 2회 보완 뒤 초안·피드백을 보존하고 발송 이벤트가 0건이다. | 고정 응답 분기 실행 |
| 새 이름과 명시된 주소를 등록한 뒤 새 실행에서 같은 이름만 제공 | 두 번째 실행이 첫 실행에서 저장한 주소를 사용한다. 이름만으로 특정할 수 없는 경우 검토 보류한다. | 주소록 PostgreSQL 연동 |
| 용건과 기한이 알려진 짧은 한국어 WAV | 실제 전사와 Luna 추출 결과의 수신자·용건·기한을 녹음과 대조할 수 있다. | 실제 모델 호출과 사람의 대조 |
| WAV 처리 뒤 API 재시작 | 동일 `thread_id`에서 최종 초안과 연락처 변경 기록을 읽는다. 중복 ID는 409, 미지원 파일은 그래프 호출 전에 415로 반환한다. | 실제 HTTP·PostgreSQL 연동 |
