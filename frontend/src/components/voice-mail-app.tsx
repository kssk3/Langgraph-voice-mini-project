"use client";

import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type Ref } from "react";
import {
  MAX_AUDIO_BYTES,
  errorText,
  isErrorResponse,
  type CheckpointSummary,
  type ErrorResponse,
  type VoiceMailHistory,
  type VoiceMailSummary,
} from "@/lib/voice-mail";

const RECENT_KEY = "voice-mail:recent";
const RECENT_LIMIT = 10;
const SAMPLE_URL = "/sample-memo.wav";

interface RecentEntry {
  threadId: string;
  title: string;
  createdAt: string;
}

type Phase = "idle" | "processing" | "loading-history";

// ── localStorage: 실패해도(사생활 보호 모드 등) 화면은 동작해야 한다 ──
function readRecent(): RecentEntry[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as RecentEntry[]) : [];
  } catch {
    return [];
  }
}

function writeRecent(entries: RecentEntry[]): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(entries));
  } catch {
    // 저장 실패는 무시한다. 최근 목록은 편의 기능일 뿐이다.
  }
}

// ── API 호출: 성공이면 본문, 실패면 공통 오류 형식으로 정규화한다 ──
type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ErrorResponse };

async function callApi<T>(input: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const response = await fetch(input, init);
    const body: unknown = await response.json().catch(() => null);
    if (response.ok) return { ok: true, data: body as T };
    if (isErrorResponse(body)) return { ok: false, error: body };
    return { ok: false, error: { code: "INTERNAL", message: `HTTP ${response.status}` } };
  } catch {
    return { ok: false, error: { code: "BACKEND_UNAVAILABLE", message: "network error" } };
  }
}

function checkFile(file: File): string | null {
  if (file.size > MAX_AUDIO_BYTES) return errorText({ code: "AUDIO_TOO_LARGE", message: "" });
  return null; // 형식(WAV/MP3)은 백엔드가 파일 앞부분 바이트로 판별한다.
}

export function VoiceMailApp() {
  const [file, setFile] = useState<File | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VoiceMailSummary | null>(null);
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[]>([]);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [unfinished, setUnfinished] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLElement>(null);

  useEffect(() => setRecent(readRecent()), []);

  // 미리듣기용 object URL은 파일이 바뀌면 해제한다.
  useEffect(() => {
    if (!file) {
      setFileUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  const busy = phase !== "idle";
  // disabled는 다음 렌더 후에야 걸린다. 같은 틱의 연속 클릭은 ref로 즉시 막는다.
  const runningRef = useRef(false);

  async function exclusive(task: () => Promise<void>) {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      await task();
    } finally {
      runningRef.current = false;
    }
  }

  function remember(entry: RecentEntry) {
    const next = [entry, ...recent.filter((r) => r.threadId !== entry.threadId)].slice(0, RECENT_LIMIT);
    setRecent(next);
    writeRecent(next);
  }

  function forget(threadId: string) {
    const next = recent.filter((r) => r.threadId !== threadId);
    setRecent(next);
    writeRecent(next);
  }

  function chooseFile(next: File | undefined) {
    if (!next) return;
    const problem = checkFile(next);
    setError(problem);
    setFile(problem ? null : next);
  }

  // 이력 API로 실행 결과를 가져온다. 체크포인트와 "끝까지 실행됐는지"는 이 응답에만 있다.
  async function fetchHistory(threadId: string) {
    return callApi<VoiceMailHistory>(`/api/voice-mail/${encodeURIComponent(threadId)}/history`);
  }

  function showHistory(history: VoiceMailHistory) {
    setResult(history.latest);
    setCheckpoints(history.checkpoints);
    setUnfinished(!history.completed);
  }

  async function loadHistory(threadId: string) {
    setPhase("loading-history");
    setError(null);
    const res = await fetchHistory(threadId);
    setPhase("idle");
    if (!res.ok) {
      if (res.error.code === "THREAD_NOT_FOUND") forget(threadId);
      setError(errorText(res.error));
      return;
    }
    showHistory(res.data);
  }

  async function submit(audio: File) {
    const threadId = crypto.randomUUID();
    const form = new FormData();
    form.append("thread_id", threadId);
    form.append("audio", audio);

    setPhase("processing");
    setError(null);
    setResult(null);
    setCheckpoints([]);
    setUnfinished(false);
    const res = await callApi<VoiceMailSummary>("/api/voice-mail/process", {
      method: "POST",
      body: form,
    });

    if (res.ok) {
      setResult(res.data);
      remember({ threadId, title: res.data.subject ?? audio.name, createdAt: new Date().toISOString() });
      // 실행 기록은 이력 API에만 있다. 실패해도 결과 화면은 그대로 둔다.
      const history = await fetchHistory(threadId);
      if (history.ok) setCheckpoints(history.data.checkpoints);
      setPhase("idle");
      return;
    }

    // PLAN: POST 응답을 받지 못했거나 이미 처리 중인 ID라면, 같은 ID의 이력부터 조회한다.
    // 백엔드가 요청을 받은 뒤 연결이 끊겼다면 저장된 실행 결과가 남아 있을 수 있다.
    if (res.error.code === "DUPLICATE_THREAD" || res.error.code === "BACKEND_UNAVAILABLE") {
      const history = await fetchHistory(threadId);
      if (history.ok) {
        showHistory(history.data);
        remember({
          threadId,
          title: history.data.latest.subject ?? audio.name,
          createdAt: new Date().toISOString(),
        });
        setPhase("idle");
        return;
      }
    }
    setError(errorText(res.error));
    setPhase("idle");
  }

  async function trySample() {
    // 샘플을 내려받는 동안에도 버튼을 잠가 중복 실행(=모델 호출 2번)을 막는다.
    setPhase("processing");
    setError(null);
    let sample: File;
    try {
      const response = await fetch(SAMPLE_URL);
      if (!response.ok) throw new Error(String(response.status));
      sample = new File([await response.blob()], "sample-memo.wav", { type: "audio/wav" });
    } catch {
      setPhase("idle");
      setError("샘플 음성을 불러오지 못했어요. 새로고침 후 다시 시도해 주세요.");
      return;
    }
    setFile(sample);
    await submit(sample);
  }

  function onDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    chooseFile(event.dataTransfer.files[0]);
  }

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="최근 메모">
        <div className="brand">
          음성 메모 → 메일
          <small>LangGraph 미니 프로젝트</small>
        </div>
        <h2>최근 메모</h2>
        {recent.length === 0 ? (
          <p className="empty-note">아직 없어요. 샘플로 먼저 해 보세요.</p>
        ) : (
          <ul className="recent-list">
            {recent.map((entry) => (
              <li key={entry.threadId}>
                <button
                  type="button"
                  className="recent-item"
                  aria-current={result?.thread_id === entry.threadId}
                  disabled={busy}
                  onClick={() => exclusive(() => loadHistory(entry.threadId))}
                >
                  <span>{entry.title}</span>
                  <span>{new Date(entry.createdAt).toLocaleString("ko-KR")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <main className="main">
        <div className="column">
          <header className="intro">
            <h1>말로 남긴 메모를 메일 초안으로</h1>
            <p>음성을 올리면 받는 사람·마감일을 찾아 메일을 쓰고, 스스로 검수까지 해요.</p>
          </header>

          <section className="card" aria-label="음성 올리기">
            <label
              className="dropzone"
              data-active={dragging}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <strong>음성 파일을 끌어다 놓거나 눌러서 고르세요</strong>
              <span>WAV · MP3, 5MB 이하</span>
              <input
                ref={inputRef}
                type="file"
                accept=".wav,.mp3,audio/wav,audio/mpeg"
                className="sr-only"
                disabled={busy}
                onChange={(e: ChangeEvent<HTMLInputElement>) => chooseFile(e.target.files?.[0])}
              />
            </label>

            {file && fileUrl && (
              <div className="file-row">
                <p>
                  선택한 파일: <strong>{file.name}</strong> ({Math.ceil(file.size / 1024)} KB)
                </p>
                <audio controls src={fileUrl} />
              </div>
            )}

            <div className="actions">
              {file ? (
                <>
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={busy}
                    onClick={() => exclusive(() => submit(file))}
                  >
                    메일 초안 만들기
                  </button>
                  <button
                    type="button"
                    className="button button-text"
                    disabled={busy}
                    onClick={() => {
                      setFile(null);
                      if (inputRef.current) inputRef.current.value = "";
                    }}
                  >
                    파일 지우기
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="button button-primary"
                  disabled={busy}
                  onClick={() => exclusive(trySample)}
                >
                  샘플 음성으로 바로 해 보기
                </button>
              )}
            </div>

            {phase === "processing" && (
              <div className="progress" role="status">
                <span>
                  <span className="spinner" aria-hidden="true" />
                  메일을 만드는 중이에요. 보통 10~30초 걸려요.
                </span>
                <ol>
                  <li>음성을 글로 옮기기</li>
                  <li>받는 사람·마감일 찾기</li>
                  <li>초안 쓰고 검수하기 (점수가 낮으면 최대 2번 고쳐 써요)</li>
                </ol>
              </div>
            )}
            {phase === "loading-history" && (
              <p role="status">
                <span className="spinner" aria-hidden="true" />
                기록을 불러오는 중이에요.
              </p>
            )}
            {error && (
              <p className="notice notice-error" role="alert">
                {error}
              </p>
            )}
          </section>

          {result && (
            <ResultView
              ref={resultRef}
              result={result}
              checkpoints={checkpoints}
              unfinished={unfinished}
            />
          )}
        </div>
      </main>
    </div>
  );
}

const STATUS_LABEL: Record<VoiceMailSummary["status"], { text: string; tone: string }> = {
  simulated_sent: { text: "발송 준비 완료 (시뮬레이션)", tone: "badge-success" },
  needs_review: { text: "사람 확인 필요", tone: "badge-warning" },
  processing: { text: "처리 중", tone: "badge-muted" },
};

const CONTACT_LABEL: Record<NonNullable<VoiceMailSummary["contact_status"]>, string> = {
  matched: "주소록에 있음",
  created: "주소록에 새로 추가",
  updated: "주소록 정보 갱신",
  unresolved: "주소를 찾지 못함",
};

function ResultView({
  ref,
  result,
  checkpoints,
  unfinished,
}: {
  ref: Ref<HTMLElement>;
  result: VoiceMailSummary;
  checkpoints: CheckpointSummary[];
  unfinished: boolean;
}) {
  // completed: false는 "아직 실행 중"과 "도중에 멈춤"을 구분하지 못한다(백엔드 계약의 한계).
  // 그래서 단정하지 않고, 다시 만들라고도 하지 않는다. 다시 만들면 모델을 한 번 더 호출하게 된다.
  const status = unfinished
    ? { text: "아직 끝나지 않음", tone: "badge-warning" }
    : STATUS_LABEL[result.status];
  const recipient = result.recipient_name ?? "받는 사람 미확인";

  return (
    <section className="card" aria-label="메일 초안" ref={ref} tabIndex={-1}>
      <div className="result-head">
        <h2>메일 초안</h2>
        <span className={`badge ${status.tone}`}>{status.text}</span>
      </div>

      {unfinished && (
        <p className="notice notice-warning">
          아직 처리 중이거나 도중에 멈췄을 수 있어요. 아래는 지금까지 저장된 상태예요. 잠시 뒤 최근 메모에서 이 항목을 다시 열어 확인해 주세요.
        </p>
      )}

      {result.status === "needs_review" && result.review_reason && (
        <p className="notice notice-warning">{result.review_reason}</p>
      )}

      <article className="mail">
        <p className="mail-to">
          받는 사람: {recipient}
          {result.recipient_email ? ` <${result.recipient_email}>` : ""}
        </p>
        <h3 className="mail-subject">{result.subject ?? "(제목 없음)"}</h3>
        <p className="mail-body">{result.body ?? "본문을 만들지 못했어요."}</p>
      </article>

      <dl className="meta">
        <div>
          <dt>마감</dt>
          <dd>{result.deadline ?? "없음"}</dd>
        </div>
        <div>
          <dt>검수 점수</dt>
          <dd>{result.quality_score !== null ? `${result.quality_score} / 5` : "-"}</dd>
        </div>
        <div>
          <dt>고쳐 쓴 횟수</dt>
          <dd>{result.iteration_count}회</dd>
        </div>
        <div>
          <dt>주소록</dt>
          <dd>{result.contact_status ? CONTACT_LABEL[result.contact_status] : "-"}</dd>
        </div>
      </dl>

      {result.feedback && (
        <details>
          <summary>검수 의견 보기</summary>
          <p>{result.feedback}</p>
        </details>
      )}

      {result.transcript && (
        <details>
          <summary>받아 적은 음성 보기</summary>
          <blockquote className="transcript">{result.transcript}</blockquote>
        </details>
      )}

      {checkpoints.length > 0 && (
        <details>
          <summary>실행 기록 {checkpoints.length}단계 보기</summary>
          <ol className="timeline">
            {[...checkpoints].reverse().map((cp, index) => (
              <li key={cp.checkpoint_id ?? index}>
                <span>
                  {cp.step ?? index}단계 · 다음: {cp.next.length ? cp.next.join(", ") : "끝"}
                </span>
                <span>{cp.quality_score !== null ? `점수 ${cp.quality_score}` : ""}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
