# 음성 비즈니스 메일 자동화 에이전트 구축

## 1. 프로젝트 개요

<aside>
💬

<u>**멀티모달 음성 분석과 자가 검증(Self-Correction) 기반 이메일 자동 발송 파이프라인**</u>

사용자가 녹음한 음성 메모로부터 **수신자 정보, 용건, 마감 기한** 등을 LLM이 스스로 파싱하여 주소록을 자동 동기화하고, 비즈니스 서식에 맞게 다듬어진 이메일을 자가 품질 검수(Self-Correction)를 거쳐 최종 발송하는 에이전트 시스템을 구축합니다.

</aside>

<u>**구현 목표**</u>

1. 멀티모달 챗 모델(init_chat_model)의 네이티브 오디오 인풋(Audio-in) 처리
2. 정형 데이터 추출(Entity Extraction)을 통한 상태(State) 누적 및 주소록 자동 갱신
3. 조건부 엣지(Conditional Edge)를 활용한 이메일 품질 평가 및 재생성 루프(Self-Correction) 구현
4. AsyncPostgresSaver를 통한 비동기 상태 저장 및 FastAPI REST API 서빙

## 2. 워크플로우 아키텍처

에이전트가 음성 내 수신자를 자동 식별하고 품질 채점 결과에 따라 스스로 재작성 루프를 도는 구조입니다.

```
[START]
          │
          ▼
   [1. 오디오 분석 & 엔티티 추출 노드]
     - 음성 전사 원문 생성
     - 수신자 식별 (이름, 언급된 이메일)
     - 이메일 초안(제목, 본문) 구조화
          │
          ▼
   [2. 주소록 조회 및 자동 동기화 노드]
     - 기존 주소록 매칭 여부 판별
     - 신규 연락처 자동 등록/갱신
          │
          ▼
   ┌──►[3. 비즈니스 품질 검수 노드 (Critic)]
   │     - 격식, 명확성, 기한 포함 여부 1~5점 채점
   │      │
   │      ▼
   │   <조건부 분기: 기준 점수 도달 여부>
   │   - 3점 이하 (최대 2회 루프) ──┐
   │                                 │
   │   - 4점 이상 (기준 통과)        │
   │      │                          ▼
   │      │                   [4. 초안 보완 노드]
   │      │                          │
   │      │                          └──────────────┘
   ▼      ▼
   [5. 메일 발송 노드]
          │
          ▼
        [END] (PostgreSQL에 최종 상태 스냅샷 저장)
```

## 3. 기술 스택

| **영역** | **기술 스택** |
| --- | --- |
| **Agent Orchestration** | LangGraph, LangChain Core |
| **Model** | init_chat_model (OpenAI Multimodal Audio-in 모델) |
| **Backend & Serving** | FastAPI, Uvicorn, Pydantic |
| **Frontend** | Jinja2 |
| **State Persistence** | PostgreSQL  |

## 4. 단계별 구현

### Step 1. State 스키마 설계 및 인프라 구축

1. PostgreSQL 환경 구성
2. VoiceMailState 정의 (TypedDict)

### Step 2. 에이전트 노드 구현

1. <u>**오디오 분석 및 엔티티 추출 노드 (process_audio)**</u>
오디오 바이너리를 모델에 직접 전달하여 [전사 원문], [수신자 이름], [메일 제목], [메일 본문]을 구조화된 텍스트/JSON으로 추출합니다.
2. <u>**주소록 자동 동기화 노드 (sync_contacts)**</u>
    - 추출된 수신자 이름이 contacts_db에 있으면 해당 이메일을 바인딩합니다.
    - 주소록에 없거나 신규 등록 포맷이 음성에 포함된 경우, 기본 이메일 규칙을 적용하거나 새 항목으로 주소록에 자동 등록합니다.
3. <u>**품질 검수 노드 (critique_draft)**</u>
비즈니스 메일 규칙(공손한 어조, 마감 일정 명시, 간결한 요청)을 기준으로 초안을 1~5점으로 평가하고 피드백을 상태에 저장합니다.
4. <u>**초안 보완 노드 (refine_draft)**</u>
    
    피드백을 반영하여 초안을 다시 작성하고 iteration_count를 1 증가시킵니다.
    
5. <u>**메일 발송 노드 (send_email)**</u>
    
    최종 검증을 통과한 이메일 정보를 콘솔에 로깅하고 발송 완료 상태 메시지를 기록합니다.
    

### Step 3. 조건부 분기(Conditional Edge)와 루프 제어

<u>**품질 기준 분기 로직**</u>

- quality_score >= 4 이거나 iteration_count >= 2인 경우: send_email 노드로 이동
- 기준 미달인 경우: refine_draft 노드를 거쳐 다시 critique_draft로 순환

### Step 4. AsyncPostgresSaver 연동 및 FastAPI 서빙

1. <u>**비동기 체크포인터 바인딩**</u>
    
    FastAPI의 lifespan 내에서 AsyncPostgresSaver를 초기화하고 checkpointer.setup()을 수행합니다.
    
2. <u>**REST API 엔드포인트**</u>
    - POST /v1/voice-mail/process: 음성 파일 경로와 thread_id를 입력받아 파이프라인 전체를 한 번에 비동기 실행(ainvoke)
    - GET /v1/voice-mail/{thread_id}/history: PostgreSQL에 저장된 실행 이력 및 최종 상태(완성된 메일, 갱신된 주소록) 조회