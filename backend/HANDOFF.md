# 백엔드 인계

Next.js·MCP 구현자가 두 API를 직접 재현하고 화면 상태를 정할 수 있도록, 2026-12-05에 **실제 서버·실제 모델·실제 PostgreSQL**로 확인한 내용을 남긴다. 설계 근거는 [PLAN.md](../PLAN.md), 오류 코드 표는 [error-codes.md](./docs/handcoding/error-codes.md)를 따른다.

## 실행

- Node / npm: `v24.21.0` / `11.19.0` (루트 `.nvmrc`)
- 검증한 코드: 커밋 `6bcc173` 위의 작업 트리(4~5단계 파일은 아직 커밋 전). 커밋한 뒤에는 이 줄을 커밋 해시로 바꾼다.
- 순서: `docker compose up -d --wait postgres` → `backend/.env` 작성(`.env.example` 기준, `OPENAI_API_KEY`·`GOOGLE_API_KEY` 필수) → `npm run dev -w backend`
- 기본 URL: http://127.0.0.1:4000 (서버 로그는 JSON 한 줄씩, 요청마다 `reqId`가 붙는다)
- 사용 모델: `OPENAI_TEXT_MODEL=gpt-6-luna`(추출·검수·보완), `GEMINI_AUDIO_MODEL=gemini-3.5-flash-lite`(음성 전사). 이번 검증에서 전사기가 실제로 쓴 모델도 `gemini-3.5-flash-lite`다. 비교용 `OpenAiTranscriber`(`gpt-audio-1.5`)는 쓰지 않았다.
- 정상 종료: `Ctrl+C`(`SIGINT`)를 보내면 연결 풀을 닫고 exit code 0으로 끝난다.

## 처음 실행할 때

**주소록(`contacts`)은 비어 있고 시드 기능이 없다.** 그래서 저장소의 샘플 음성(`frontend/public/sample-memo.wav`, "김민수 님께 …", 이메일 언급 없음)을 새 DB에 그대로 보내면 `simulated_sent`가 아니라 **`needs_review`**(`review_reason: "새 수신자의 이메일을 알 수 없다"`)로 끝난다. 샘플 음성으로 성공 사례를 보려면 먼저 연락처를 등록한다. `contacts` 테이블은 서버가 시작할 때 만들어지므로 **서버를 한 번 띄운 뒤에** 아래를 실행한다(새 DB에서 먼저 실행하면 `relation "contacts" does not exist`). 등록하는 주소는 **ASCII 이메일**이어야 한다. 그렇지 않은 값을 손으로 넣으면 그 이름을 찾는 모든 요청이 500이 된다.

```bash
docker compose exec -T postgres psql -U voice_mail -d voice_mail -c "INSERT INTO contacts (name, email) VALUES ('김민수', 'minsu@example.com') ON CONFLICT DO NOTHING;"
```

이번 검증은 학습용 `voice_mail` DB를 건드리지 않으려고 서버의 `DATABASE_URL`만 `voice_mail_test`로 덮어써서 실행했다(셸의 환경 변수가 `--env-file`보다 우선한다). 녹음 중 `reg2.wav`는 macOS `say -v Yuna`로 만든 가상 인물 음성이다.

## 검증한 사례 (요청 · 응답 원문)

각 요청은 새 UUID를 `thread_id`로 쓴다. 응답에서 모델이 지어낸 개인 메일 주소의 로컬 파트만 `(생략)`으로 가렸다(저장소의 gitleaks `personal-mailbox` 규칙 때문이다). 나머지는 원문 그대로다.

### 1. 검토 보류 (`needs_review`) — 주소록이 비어 있을 때

```bash
curl -s -X POST http://127.0.0.1:4000/v1/voice-mail/process -F thread_id=$(uuidgen | tr A-Z a-z) -F audio=@frontend/public/sample-memo.wav
```

```json
{"thread_id":"2f1d67a4-60d8-4683-8ce6-08ef11804053","status":"needs_review","transcript":"김민수님께 12월 7일 오후 3시까지 회의한 건을 보내달라고 요청해 줘.","recipient_name":"김민수","recipient_email":null,"subject":"회의 관련 내용 전달 요청","body":"김민수님께,\n\n안녕하세요. 회의한 건을 12월 7일 오후 3시까지 보내 주시기를 부탁드립니다.\n\n감사합니다.","deadline":"12월 7일 오후 3시까지","quality_score":null,"feedback":null,"iteration_count":0,"contact_status":"unresolved","review_reason":"새 수신자의 이메일을 알 수 없다"}
```

HTTP 200. 검수 전에 끝나므로 `quality_score`·`feedback`은 `null`이다. 같은 녹음인데도 전사문이 "회의 안건"이 아니라 "회의한 건"으로 나왔다(한계 참고).

### 2. 성공 (`simulated_sent`) — 새 이름과 말한 주소를 등록

녹음 내용(사람이 만든 합성 음성): "김민수 님께 금요일 오전 열 시까지 분기 보고서를 보내 달라고 요청해 줘. 김민수 님의 이메일 주소는 엠 아이 엔 에스 유 앳 이 엑스 에이 엠 피 엘 이 닷 컴 이야."

```json
{"thread_id":"946c1954-9d62-4496-bb8c-6ffb9bc1e225","status":"simulated_sent","transcript":"김민수 님께 금요일 오전 10시까지 분기 보고서를 보내 달라고 요청해 줘. 김민수 님의 이메일 주소는 (생략)@gmail.com이야.","recipient_name":"김민수","recipient_email":"(생략)@gmail.com","subject":"분기 보고서 송부 요청","body":"김민수 님께,\n\n금요일 오전 10시까지 분기 보고서를 보내 주시기 바랍니다.\n\n감사합니다.","deadline":"금요일 오전 10시까지","quality_score":5,"feedback":"공손한 표현을 사용했고, 분기 보고서 송부 요청이 명확합니다. 전사문과 동일한 기한인 금요일 오전 10시까지가 포함되어 있습니다.","iteration_count":0,"contact_status":"created","review_reason":null}
```

HTTP 200. **주의: 녹음에서 말한 주소는 `minsu@example.com`인데 전사문의 주소는 전혀 다른 것이다**(한계의 "말한 이메일 주소"). 이 응답은 `contact_status: "created"`로 그 주소를 주소록에 저장했다.

### 3. 저장된 주소 재사용 (`matched`) — 이름만 말한 새 실행

2번 직후, 샘플 음성(이메일 언급 없음)을 새 `thread_id`로 보냈다.

```json
{"thread_id":"fe5a227a-f90f-4083-afaf-4a2388befc22","status":"simulated_sent","transcript":"김민수 님께 12월 7일 오후 3시까지 회의 안 건을 보내 달라고 요청해 줘.","recipient_name":"김민수","recipient_email":"(생략)@gmail.com","subject":"회의 안건 전달 요청","body":"김민수 님께,\n\n안녕하세요. 회의 안건을 12월 7일 오후 3시까지 보내 주시면 감사하겠습니다.\n\n감사합니다.","deadline":"12월 7일 오후 3시까지","quality_score":5,"feedback":"공손한 어조로 요청이 명확하며, 전사문과 동일한 마감 기한인 12월 7일 오후 3시까지가 포함되어 있습니다.","iteration_count":0,"contact_status":"matched","review_reason":null}
```

HTTP 200. 2번에서 저장한 주소를 이름만으로 찾았다.

### 4. 이력 조회

```bash
curl -s http://127.0.0.1:4000/v1/voice-mail/946c1954-9d62-4496-bb8c-6ffb9bc1e225/history
```

HTTP 200. 응답은 `latest`(2번과 같은 요약), `completed`, `checkpoints[]`(최신순)다. 체크포인트 요약(`step`, `next`)만 줄이면 다음과 같다.

```json
{"completed":true,"checkpoints":[
  {"step":4,"next":[]},
  {"step":3,"next":["send_email"]},
  {"step":2,"next":["critique_draft"]},
  {"step":1,"next":["sync_contacts"]},
  {"step":0,"next":["process_audio"]},
  {"step":-1,"next":["__start__"]}
]}
```

각 항목에는 `checkpoint_id`, `created_at`, `quality_score`, `iteration_count`, `subject`, `body`도 들어 있다. `completed: false`이고 `next`가 비어 있지 않으면 처리 중이거나 중단된 실행이다.

### 5. 409 중복 `thread_id`

```json
{"code":"DUPLICATE_THREAD","message":"이미 사용한 thread_id: 946c1954-9d62-4496-bb8c-6ffb9bc1e225"}
```

### 6. 415 잘못된 파일 (`backend/package.json`을 `audio`로 전송)

```json
{"code":"UNSUPPORTED_AUDIO","message":"WAV 또는 MP3만 처리한다"}
```

### 7. 400 UUID가 아닌 `thread_id`

```json
{"code":"INVALID_REQUEST","message":"처리 요청이 올바르지 않다","fields":{"threadId":["thread_id는 UUID여야 한다"]}}
```

### 8. 404 없는 이력

```json
{"code":"THREAD_NOT_FOUND","message":"저장된 실행 이력이 없다."}
```

### 9. 서버 재시작 후

서버를 `SIGINT`로 종료하고 다시 띄운 뒤 4번과 같은 요청을 보냈다. HTTP 200, `completed: true`, 체크포인트 6개가 그대로 나왔다. 같은 `thread_id`로 다시 POST하면 여전히 409다(`inFlight`는 메모리라 사라졌지만 저장된 이력으로 판단한다).

### 추가로 확인한 오류 응답

| 요청 | 결과 |
| --- | --- |
| `audio` 필드 없음 | 400 `INVALID_FORM`, `fields.audio: ["audio 파일이 필요하다"]` |
| 5.5 MB 파일 | 413 `AUDIO_TOO_LARGE` |
| UUID가 아닌 경로의 `GET …/history` | 400 `INVALID_REQUEST`, `fields.threadId` |

## 화면이 구분해야 할 상태

| status / HTTP | 화면에 보여 줄 것 |
| --- | --- |
| 처리 중(요청 대기) | 모델 호출 세 번(전사·추출·검수)이라 수 초가 걸린다(이번 검증의 서버 로그 실측은 5.1초·5.7초·7.1초). 진행 표시와 중복 제출 방지가 필요하다 |
| `simulated_sent` (200) | 수신자, 제목·본문, 기한, 점수, 보완 횟수, 연락처 처리 결과(`created`·`matched`·`updated`) |
| `needs_review` (200) | `review_reason`, 마지막 초안, 있으면 피드백. 오류가 아니다. `contact_status: "unresolved"`이면 `quality_score`·`feedback`은 `null`이다 |
| 4xx / 5xx | `code`로 분기하고 `message`는 보조로 표시. 409는 같은 ID의 이력부터 조회 |
| `completed: false` 이력 | 처리 중 또는 중단된 실행의 부분 상태. 완료 결과와 구별해 표시 |

## 확인된 한계

- **503 미구현**: 저장소(PostgreSQL) 장애는 500 `INTERNAL`로 나간다. 확장 과제는 [05-rest-api.md](./docs/handcoding/05-rest-api.md#확장-과제).
- **말한 이메일 주소를 믿을 수 없다**: 같은 문장을 두 방식으로 녹음해 봤다. 한글 발음으로 말하면 "민수@example.com"·"민수앳이그젬플닷컴"처럼 한글이 섞여 전사된다. 철자로 말하면 Gemini가 말하지 않은, 형식이 유효한 주소를 **지어냈다**(2번 사례). 시스템은 확인 없이 `created`로 저장하고 이후 같은 이름의 모든 실행이 그 주소를 쓴다. 현재 방어는 형식 검사뿐이다. 새 주소를 등록하기 전에 사용자가 확인하는 단계가 후속 과제다.
- **전사 오류와 비결정성**: 같은 샘플 WAV가 실행마다 "회의 안건"·"회의 안 건"·"회의한 건"으로 달리 전사됐다(`temperature: 0`을 줬어도 그렇다). 합성 음성의 "박지영"은 "탁지혁"·"박지혁"으로 전사돼 이름 매칭에 실패할 수 있다. 수신자 이름이 잘못 전사되면 주소록에서 찾지 못해 `needs_review`가 되거나 새 연락처가 생길 수 있다.
- **Gemini 무료 등급 기준**: 요청 한도가 낮고 입력이 Google 제품 개선에 쓰인다. 실습 녹음에는 가상의 이름·주소를 쓴다.
- **`gpt-6-luna`는 `temperature`를 받지 않는다**: 넣으면 `400 unsupported_parameter`다. `OpenAiMailWriter`에서 옵션을 뺐다.
- **무음 녹음과 빈 모델 출력은 500이고 `thread_id`가 소진된다**: 전사문이 비었거나(무음) 모델이 제목·본문을 비워서 돌려주면 502가 아니라 500 `INTERNAL`로 나간다. 그 `thread_id`로 다시 보내면 409이고 이력은 `processing`/`completed: false`로 남는다. 새 UUID로 다시 시도하면 된다. 화면은 제출마다 새 UUID를 만들므로 사용자는 '모델 오류'가 아닌 일반 500을 보게 된다.
- 실행당 녹음 1건, 수신자 1명.
- 처리 중 서버가 죽으면 자동 재개하지 않는다(이력 조회로 부분 상태 확인).
- 브라우저 녹음 포맷은 미결정이다.

### 이번에 확인하지 못한 것

- 보완 루프(점수 3점 이하)를 **실제 모델로** 돌린 실행: 실제 응답이 모두 5점이라 `iteration_count`가 늘지 않았다. `refine()` 단독 호출만 실제로 확인했다(제목·본문은 바뀌고 기한 필드와 본문의 기한 문구는 유지). 분기는 테스트 대역으로 검증한다.
- 비교용 `OpenAiTranscriber`(`gpt-audio-1.5`) 실호출. 같은 `temperature: 0` 옵션이 있어 같은 오류가 날 수 있다.
- Next.js 화면과 MCP 서버를 이 실제 백엔드에 연결한 통합(6단계 로드맵의 클라이언트 쪽 검증).

## 이미 있는 프론트엔드

`frontend/`의 Next.js 화면은 이 계약대로 만들어져 있고 [6단계 문서](./docs/handcoding/06-nextjs-handoff.md#이미-있는-프론트엔드)에 구성이 정리돼 있다. 위 "처음 실행할 때"의 시드를 먼저 하지 않으면 **샘플 음성으로 바로 해 보기**가 `needs_review`로 끝난다.
