# 백엔드 손코딩 가이드

[ROADMAP.md](../../ROADMAP.md)의 0~6단계를 **보면서 직접 타이핑**할 수 있도록 단계별 참고 코드와 확인 방법을 정리했다. 설계 근거는 [PLAN.md](../../../PLAN.md), 과제 명세는 [PROJECT.md](../../../PROJECT.md)를 따른다.

## 이 가이드를 쓰는 방법

현재 저장소에는 0~5단계의 구현이 모두 있고 `npm test -w backend`로 확인할 수 있다(4단계 PostgreSQL 테스트는 `TEST_DATABASE_URL`이 필요하다). 실제 모델 응답을 확인하는 명령은 [3단계 확인하기](./03-real-model.md#확인하기)에 있고, 서버를 띄워 확인한 요청·응답과 한계는 [HANDOFF.md](../../HANDOFF.md)에 있다. 저장소의 연동 상태는 [현재 구현 상태](../../../README.md#현재-구현-상태)를 참고한다.

1. **단계 문서를 위에서 아래로** 따라간다. 파일 순서는 "의존받는 쪽 먼저"(도메인 → 애플리케이션 → 인프라 → 테스트)로 정렬했다. 그래서 각 파일을 다 쓴 시점에 `npm run typecheck -w backend`가 통과해야 한다.
2. 복사·붙여넣기보다 **직접 타이핑**한다. 각 코드 위의 설명을 먼저 읽고, 타이핑하면서 "이 줄이 없으면 무엇이 깨질까"를 생각해 본다.
3. TDD로 연습하고 싶다면 단계마다 **테스트 파일을 먼저** 타이핑하고(RED), 구현 파일을 채워서(GREEN) 통과시키는 순서로 바꿔도 된다. 테스트는 `test/fakes.ts`만 있으면 컴파일된다.
4. 단계 끝의 **확인하기**를 실제로 실행하고 **스스로 설명해 보기** 질문에 답한다. 답을 못 하면 그 단계로 돌아간다.
5. 코드가 막히면 단계 문서 끝의 **자주 막히는 곳**을 먼저 본다.

## 단계 목록

| 단계 | 문서 | 새로 익히는 것 |
| --- | --- | --- |
| 0 | [00-setup.md](./00-setup.md) | 환경 확인, `test` 스크립트, tsconfig |
| 1 | [01-fixed-run.md](./01-fixed-run.md) | 값 객체, 포트, `StateSchema`, 노드, 직선 그래프, 테스트 대역 |
| 2 | [02-refine-loop.md](./02-refine-loop.md) | 조건부 엣지, 루프, `MemorySaver`, `thread_id`, 상태 이력 |
| 3 | [03-real-model.md](./03-real-model.md) | `initChatModel`, Structured Outputs + Zod, Gemini 오디오 입력 |
| 4 | [04-postgres.md](./04-postgres.md) | `PostgresSaver.setup()`, `pg` 저장소, 재시작 후 이력 |
| 5 | [05-rest-api.md](./05-rest-api.md) | Fastify multipart, 입력 검증, 오류 코드, 조립 지점 |
| 6 | [06-nextjs-handoff.md](./06-nextjs-handoff.md) | 인계 문서 작성, 프론트엔드 연결 |
| 참고 | [error-codes.md](./error-codes.md) | 공통 오류 코드 표와 화면 처리 기준 |

## 최종 파일 구조

```text
backend/
├── src/
│   ├── domain/                     # 1단계: 업무 규칙(값 객체)
│   │   ├── domain-error.ts
│   │   ├── email-address.ts
│   │   ├── contact.ts
│   │   ├── email-draft.ts
│   │   └── draft-review.ts
│   ├── application/                # 1~3단계: 포트, 정책, 유스케이스
│   │   ├── schemas.ts              # 1·2단계: Zod 입력 규칙
│   │   ├── ports.ts
│   │   ├── sync-recipient.ts
│   │   ├── review-policy.ts        # 2단계
│   │   ├── voice-mail-summary.ts   # 2단계
│   │   ├── errors.ts               # 2·3단계
│   │   ├── process-voice-mail.ts   # 2단계
│   │   └── get-voice-mail-history.ts
│   ├── infrastructure/
│   │   ├── graph/                  # 1·2단계: LangGraph
│   │   │   ├── state.ts
│   │   │   ├── nodes.ts
│   │   │   ├── build-graph.ts
│   │   │   └── langgraph-voice-mail-workflow.ts
│   │   ├── memory/                 # 1단계: 메모리 주소록, 모의 발송
│   │   ├── call-model.ts           # 3단계: 모델 예외를 애플리케이션 오류로 변환
│   │   ├── gemini/                 # 3단계: 음성 전사
│   │   ├── openai/                 # 3단계: 추출·검수·보완
│   │   └── postgres/               # 4단계
│   ├── presentation/http/          # 5단계: Fastify
│   ├── config.ts                   # 5단계
│   └── main.ts                     # 5단계: 조립 지점
├── test/                           # 단계별 테스트 + fakes.ts(테스트 대역)
└── scripts/                        # 터미널 관찰용 스크립트
```

의존 방향은 `presentation → application → domain`이고, `infrastructure`는 `application/ports.ts`의 인터페이스를 구현한다. 도메인 파일은 LangGraph·Fastify·pg를 **한 줄도 import하지 않는다**. 타이핑하면서 이 규칙이 지켜지는지 확인해 보자.

```mermaid
flowchart LR
    P[presentation/http] --> A[application]
    A --> D[domain]
    I[infrastructure] -. 포트 구현 .-> A
    I --> D
    M[main.ts] --> P
    M --> I
```

## 입력 검증 원칙 (Zod)

**코드 밖에서 들어오는 값은 경계에서 한 번 Zod로 검증하고, 안쪽 코드는 검증된 타입을 믿는다.** 경계마다 실패의 의미가 다르므로 오류도 다르게 처리한다.

| 경계 | 검증하는 것 | 파일 | 단계 | 실패하면 |
| --- | --- | --- | --- | --- |
| ① 유스케이스 입력 타입 | 오디오 바이트·형식 | `application/schemas.ts` | 1 | 타입은 `z.infer`로 스키마에서 끌어낸다 |
| ② 그래프 상태·컨텍스트 | 노드가 반환한 값, 실행 컨텍스트 | `infrastructure/graph/state.ts` | 1 | LangGraph가 실행을 멈춘다(우리 코드의 버그) |
| ③ 유스케이스 명령 | `thread_id` UUID, 빈 오디오 | `application/schemas.ts` | 2 | `InvalidCommandError` → 400 `INVALID_REQUEST` |
| ④ 모델 응답 | 추출·검수·보완 JSON | `infrastructure/openai/schemas.ts` | 3 | `ModelUnavailableError`, HTTP 502 매핑은 5단계 |
| ⑤ DB 행 | `contacts` 행의 모양 | `infrastructure/postgres/pg-contact-repository.ts` | 4 | 500 (데이터 문제) |
| ⑥ 환경 변수 | 키·URL·포트 | `config.ts` | 5 | 서버가 기동하지 않는다 |
| ⑦ HTTP 폼 | 필드 존재와 타입 | `presentation/http/app.ts` | 5 | 400 `INVALID_FORM` |

Zod를 쓰지 않는 곳도 일부러 정했다.

- **도메인 규칙은 클래스로 둔다.** `EmailAddress`, `DraftReview`는 "잘못된 값으로는 객체를 만들 수 없다"는 불변식과 `passes()`, `revise()` 같은 행동을 함께 가진다. Zod는 경계의 **데이터 모양**, 도메인 클래스는 **업무 의미**를 맡는다.
- **파일 형식은 매직 바이트로 판별한다.** 415는 "모양이 틀렸다(400)"와 다른 의미라 Zod 오류와 섞지 않는다.
- **ZodError를 전역으로 400에 묶지 않는다.** 모델 응답이나 DB 행 검증 실패까지 클라이언트 잘못으로 보이게 되기 때문이다. 경계마다 애플리케이션 오류로 바꿔 던진다.

## 사용하는 모델 (2026-12-03)

| 역할 | 모델 | 키 |
| --- | --- | --- |
| 음성 전사 | Google `gemini-3.5-flash-lite` (무료 등급 가능) | `GOOGLE_API_KEY` |
| 추출·검수·보완 | OpenAI `gpt-6-luna` | `OPENAI_API_KEY` |

- 전사기는 3단계의 `GeminiTranscriber`다. 같은 포트의 OpenAI 구현(`OpenAiTranscriber`)은 비교용 선택 항목으로 남겼다.
- 무료 등급의 입력은 Google 제품 개선에 쓰이므로, 실습 녹음에는 가상의 이름과 주소를 쓴다.

## 진행 체크리스트

- [ ] 0단계: 환경 확인, `npm test -w backend` 스크립트 추가
- [ ] 1단계: 고정 데이터 한 건 모의 발송, 노드별 필드 설명 가능
- [ ] 2단계: `2→4`, `2→3→4`, `2→3→3` 세 경로와 thread별 이력
- [ ] 3단계: Luna 구조화 응답, Gemini로 실제 WAV 전사
- [ ] 4단계: 재시작 후 같은 `thread_id` 이력, 저장된 연락처 재사용
- [ ] 5단계: 실제 WAV POST, GET 이력, 파일 오류, 검토 보류
- [ ] 6단계: 인계 문서

## 참고 코드의 검증 상태 (2026-12-03)

문서의 코드는 하나의 원본에서 단계별 스냅샷을 만들어 **각 단계 시점마다 따로** 타입체크와 테스트를 돌린 결과다. Node `24.21.0`, `@langchain/langgraph 1.7.6`, `@langchain/openai 1.8.6`, `@langchain/google-genai 2.3.6`, `fastify 5.12.8`, `zod 4.6.7` 기준이다.

| 단계 | 실제로 확인한 것 |
| --- | --- |
| 1단계 | tsc 통과 · 누적 테스트 2개 통과 |
| 2단계 | tsc 통과 · 누적 테스트 9개 통과 |
| 3단계 | tsc 통과 · 누적 테스트 9개 통과 (OpenAI 실호출은 미실행) |
| 4단계 | tsc 통과 · 누적 테스트 10개 통과 (별도 scratch DB에서 실제 PostgreSQL 사용) |
| 5단계 | tsc 통과 · 누적 테스트 15개 통과 + 실제 서버 기동 후 curl로 400(`INVALID_REQUEST`·`INVALID_FORM`)·415·404 확인 |

**2026-12-03 시점에 확인하지 않은 것:** OpenAI·Gemini 실제 호출(전사·추출·검수·보완)은 실행하지 않았고, 요청 형식과 전사 응답 파싱은 네트워크를 가로채 오프라인으로만 확인했다. 아래 절이 이를 실제 호출로 대체한다.

## 실제 호출 검증 (2026-12-05)

실제 `gpt-6-luna`, `gemini-3.5-flash-lite`, Docker PostgreSQL 17, 실제 Fastify 서버로 확인했다. 요청·응답 원문과 한계는 [HANDOFF.md](../../HANDOFF.md)에 있다.

| 확인 | 결과 |
| --- | --- |
| 3단계 ① 추출·검수 (`try-extract.ts`) | 수신자 `김민수`, 기한이 원문과 일치, 점수 1~5 정수. 처음에는 `temperature: 0` 때문에 400이었다(아래 "문서 코드에서 고친 것") |
| 3단계 ② Gemini 전사 (`try-transcribe.ts`) | 샘플 WAV가 녹음과 일치하게 전사됨. 같은 파일도 실행마다 "안건"이 "한 건"으로 달리 전사될 수 있음 |
| 3단계 ③ 보완 (`refine`) | 제목·본문이 바뀌고 기한 필드와 본문 속 기한 문구가 유지됨 |
| 5단계 HTTP | 200 `needs_review`, 200 `simulated_sent`(`created`), 200 `simulated_sent`(`matched`), 이력 200, 409, 415, 400, 404 |
| 4단계 재시작 | 서버 재시작 후 같은 `thread_id` 이력을 읽고 중복 ID는 여전히 409 |

**문서 코드에서 고친 것** (오프라인 검증으로는 드러나지 않았다)

1. `OpenAiMailWriter`의 `temperature: 0` 제거: `gpt-6-luna`가 `400 Unsupported parameter: 'temperature'`로 거부한다.
2. `EmailAddress`의 정규식을 ASCII 규칙으로 변경: 한국어 음성에서 `민수@example.com`이 전사되자 도메인은 받아들였고 그래프 상태의 `z.email()`이 거부했다. `sync_contacts`가 주소록에 먼저 저장한 뒤 실패해서, 잘못된 연락처가 남아 같은 이름의 이후 요청이 모두 500이 됐다.

**추가한 테스트** (누적 33개): `contact-resolution.test.ts`는 주소록 분기(`matched`·`created`·`updated`·`unresolved` 여러 경우)와 위 2번 회귀를, `stage5-error-paths.test.ts`는 처리 중 ID 예약(409), 502, 500 응답에 내부 문구가 실리지 않는 것을 확인한다. 같은 파일의 한 테스트는 `audio`가 아닌 이름의 파일 필드가 무응답이 아니라 400이 되는지, `stage4-pool-errors.test.ts`는 유휴 연결이 끊겨도 프로세스가 죽지 않는지 확인한다(둘 다 `claude-review` 지적을 재현한 회귀 테스트).

**아직 확인하지 않은 것:** 비교용 `OpenAiTranscriber`(`gpt-audio-1.5`) 실호출, Next.js·MCP를 실제 백엔드에 연결한 통합, 점수 3점 이하로 보완 루프가 도는 실제 모델 실행.
