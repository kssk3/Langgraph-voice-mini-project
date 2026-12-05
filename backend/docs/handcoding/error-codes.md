# 공통 오류 코드

백엔드의 모든 오류 응답은 한 가지 모양이다. 클라이언트는 **`code`로 분기**하고, `message`는 사람에게 보여 주는 용도로만 쓴다. 메시지는 바뀔 수 있지만 코드는 바꾸지 않는다.

```json
{ "code": "INVALID_REQUEST", "message": "처리 요청이 올바르지 않다", "fields": { "threadId": ["thread_id는 UUID여야 한다"] } }
```

`fields`는 400 응답에서만 들어가며, Zod의 `fieldErrors`를 그대로 담는다. 코드와 상태의 단일 기준은 `backend/src/presentation/http/error-codes.ts`의 `ERROR_STATUS`다(5단계).

## 코드 표

| 코드 | HTTP | 언제 | 어디서 만들어지나 | 클라이언트(화면) 처리 |
| --- | --- | --- | --- | --- |
| `INVALID_FORM` | 400 | multipart가 아니거나 `audio`·`thread_id` 필드가 없음 | HTTP 폼 스키마 (`app.ts`) | 입력란 옆에 `fields` 표시 |
| `INVALID_REQUEST` | 400 | `thread_id`가 UUID가 아님. 유스케이스를 직접 부르는 경로(현재 없음)에서는 빈 오디오도 여기로 온다. MCP도 HTTP로 호출하므로 빈 파일은 아래 `UNSUPPORTED_AUDIO`가 된다 | 유스케이스 Zod 스키마 → `InvalidCommandError` | 클라이언트 버그. 새 UUID로 다시 시도 |
| `BAD_REQUEST` | 400 | Fastify가 거절한 요청(지원하지 않는 Content-Type 등) | Fastify | 클라이언트 버그로 기록 |
| `THREAD_NOT_FOUND` | 404 | 저장된 실행 이력이 없음 | 이력 조회 라우트 | 최근 목록에서 제거, "기록 없음" 표시 |
| `DUPLICATE_THREAD` | 409 | 이미 쓴 `thread_id`이거나 처리 중 | `ProcessVoiceMail` → `DuplicateThreadError` | 같은 ID의 이력부터 조회 |
| `AUDIO_TOO_LARGE` | 413 | 파일이 5 MiB 초과 | `@fastify/multipart` 한도 | 파일 크기 안내 |
| `UNSUPPORTED_AUDIO` | 415 | 파일 앞부분이 WAV/MP3가 아님. 빈 파일도 형식을 알 수 없어 여기로 온다(HTTP에서는 형식 판별이 유스케이스보다 먼저다) | 매직 바이트 판별 (`audio-format.ts`) | 지원 형식 안내 |
| `INTERNAL` | 500 | 예상하지 못한 오류(DB 장애 포함) | 오류 처리기 기본값 | "잠시 후 다시 시도" + 서버 로그 확인 |
| `MODEL_UNAVAILABLE` | 502 | OpenAI·Gemini 호출 실패, 모델 응답 스키마 위반, 무료 한도 초과 | `callModel()` → `ModelUnavailableError` | "모델 연결 실패, 다시 시도" |

프론트엔드 프록시만 쓰는 코드가 하나 더 있다. 백엔드가 아니라 Next.js 서버가 만든다.

| 코드 | HTTP | 언제 | 어디서 | 화면 처리 |
| --- | --- | --- | --- | --- |
| `BACKEND_UNAVAILABLE` | 503 | Next.js 서버가 `BACKEND_BASE_URL`에 연결하지 못함 | `frontend/src/lib/backend.ts` | "백엔드가 켜져 있는지 확인" |

`needs_review`(검토 보류)는 오류가 아니다. 그래프가 정상 종료한 결과라 **200**으로 오고 `status` 필드로 구분한다.

## 규칙

1. 새 오류가 필요하면 `ERROR_STATUS`에 코드를 추가하고, `app.ts`의 `toHttpError()`에서만 변환한다.
2. 애플리케이션·도메인 계층은 HTTP 상태를 모른다. 전용 오류 클래스(`InvalidCommandError`, `DuplicateThreadError`, `ModelUnavailableError`)를 던질 뿐이다.
3. `ZodError`를 전역으로 400에 매핑하지 않는다. 모델 응답이나 DB 행의 Zod 실패는 클라이언트 잘못이 아니다.
4. **알 수 없는 경로는 계약 밖이다.** 존재하지 않는 경로(예: 잘못된 `BACKEND_BASE_URL`)는 `{code, message}`가 아니라 Fastify 기본 404 본문(`{"message","error","statusCode"}`)을 돌려준다. 클라이언트는 이 모양을 `code`로 분기할 수 없으므로 알 수 없는 오류로 취급한다. 코드로 만들고 싶다면 `ERROR_STATUS`에 `NOT_FOUND: 404`와 `setNotFoundHandler`를 추가하고 프런트엔드의 `ErrorCode` 목록(`frontend/src/lib/voice-mail.ts`)도 함께 고친다. MCP는 `code`를 문자열 그대로 전달하므로 고칠 목록이 없다.
5. PLAN의 503(저장소 가용성)은 아직 없다. 지금은 `INTERNAL`(500)로 나간다. 추가할 때는 `STORAGE_UNAVAILABLE: 503`을 표에 넣고 저장소 어댑터에서 전용 오류를 던진다.
