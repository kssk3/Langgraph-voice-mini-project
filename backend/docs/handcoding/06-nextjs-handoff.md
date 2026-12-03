# 6단계. Next.js 인계

> 완료 기준: 후속 구현자가 두 API의 예시를 직접 재현하고 화면 상태를 결정할 수 있다.

코드는 없다. 5단계에서 남긴 요청과 응답으로 `backend/HANDOFF.md`를 작성한다. 아래 틀을 채운다.

```markdown
# 백엔드 인계

## 실행
- Node / npm 버전:
- 순서: `docker compose up -d --wait postgres` → `backend/.env` 작성(.env.example 기준) → `npm run dev -w backend`
- 기본 URL: http://127.0.0.1:4000
- 사용 모델: OPENAI_TEXT_MODEL=, GEMINI_AUDIO_MODEL= (전사기가 실제로 쓴 모델도 적는다)

## 검증한 사례 (요청 · 응답 원문)
1. 성공(simulated_sent):
2. 검토 보류(needs_review) — 사유:
3. 415 잘못된 파일:
4. 409 중복 thread_id:
5. 404 없는 이력:
6. 재시작 후 이력 조회:

## 화면이 구분해야 할 상태
| status / HTTP | 화면에 보여 줄 것 |
| --- | --- |
| 처리 중(요청 대기) | |
| simulated_sent | 수신자, 제목·본문, 기한, 점수, 보완 횟수 |
| needs_review | 보류 사유, 마지막 초안, 피드백 |
| 4xx / 5xx | code, message |

## 확인된 한계
- 503 미구현(저장소 오류는 500)
- 음성 전사는 Gemini 무료 등급 기준: 요청 한도가 낮고 입력이 Google 제품 개선에 쓰인다
- 실행당 녹음 1건, 수신자 1명
- 처리 중 서버가 죽으면 자동 재개하지 않음 (이력 조회로 부분 상태 확인)
- 브라우저 녹음 포맷 미결정
```

## 이미 있는 프론트엔드

`frontend/`에 이 계약대로 만든 Next.js 화면이 있다. 인계 문서를 채운 뒤, 실제 응답으로 화면이 맞게 그려지는지 확인한다.

| 파일 | 역할 |
| --- | --- |
| `src/lib/voice-mail.ts` | 응답 타입, 오류 코드 → 한국어 안내 문구 |
| `src/lib/backend.ts` | 서버 전용 프록시. 백엔드에 연결하지 못하면 503 `BACKEND_UNAVAILABLE` |
| `src/app/api/voice-mail/**/route.ts` | 같은 출처 `/api/*` → `BACKEND_BASE_URL` 중계 |
| `src/components/voice-mail-app.tsx` | 샘플 음성 한 번 클릭 실행, 업로드, 결과·이력 표시 |
| `public/sample-memo.wav` | "김민수 님께 12월 7일 오후 3시까지…" 샘플 녹음 |

실행: 백엔드를 켠 뒤 `npm run dev -w frontend` → http://127.0.0.1:3000 에서 **샘플 음성으로 바로 해 보기**.

## 스스로 설명해 보기

- POST 응답을 받지 못한 클라이언트는 무엇을 먼저 해야 하는가? (PLAN: 같은 ID의 이력부터 조회)
- `completed: false`인 이력은 화면에서 어떻게 보여 줘야 하는가?
