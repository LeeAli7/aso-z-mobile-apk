/**
 * Единый реестр активных ходов агента.
 *
 * Раньше статус «работает» жил одновременно в streamingRef, streamingSessions,
 * lastBeatRef, runStateRef, таблице фоновых задач и флагах messages[]. Из-за
 * этого аварийный финал мог погасить один источник и оставить остальные.
 * Теперь источник правды один — запись SessionRun на сессию; экраны читают
 * только его. Сообщения и UI чистятся идемпотентным finishSessionRun.
 */
export type SessionRunPhase = "streaming" | "finalizing";

export interface SessionRun {
  sessionId: string;
  runId: string;
  phase: SessionRunPhase;
  startedAt: number;
  lastBeat: number;
  controller: AbortController | null;
  stop: boolean;
  toolBusy: boolean;
  /** Локальная отмена отложенного рендера текста (задаётся экраном чата). */
  cancelPaint?: (() => void) | null;
}

const runs = new Map<string, SessionRun>();
const listeners = new Set<() => void>();
let seq = 0;
let version = 0;

function emit() {
  version += 1;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {}
  }
}

export function subscribeSessionRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSessionRunsVersion(): number {
  return version;
}

export function getSessionRun(sessionId: string): SessionRun | undefined {
  return runs.get(sessionId);
}

/** Начать ход. Старый осиротевший ход той же сессии заменяется новым. */
export function startSessionRun(sessionId: string): SessionRun {
  const prev = runs.get(sessionId);
  if (prev?.cancelPaint) {
    try {
      prev.cancelPaint();
    } catch {}
  }
  seq += 1;
  const now = Date.now();
  const run: SessionRun = {
    sessionId,
    runId: `run-${seq}`,
    phase: "streaming",
    startedAt: now,
    lastBeat: now,
    controller: null,
    stop: false,
    toolBusy: false,
    cancelPaint: null,
  };
  runs.set(sessionId, run);
  emit();
  return run;
}

export function setSessionRunPhase(sessionId: string, phase: SessionRunPhase) {
  const run = runs.get(sessionId);
  if (!run || run.phase === phase) return;
  run.phase = phase;
  emit();
}

export function beatSessionRun(sessionId: string) {
  const run = runs.get(sessionId);
  if (run) run.lastBeat = Date.now();
}

export function setSessionRunController(sessionId: string, controller: AbortController | null) {
  const run = runs.get(sessionId);
  if (run) run.controller = controller;
}

export function setSessionRunToolBusy(sessionId: string, busy: boolean) {
  const run = runs.get(sessionId);
  if (run) run.toolBusy = busy;
}

export function setSessionRunCancelPaint(sessionId: string, cancel: (() => void) | null) {
  const run = runs.get(sessionId);
  if (run) run.cancelPaint = cancel;
}

/** Запросить остановку: пометить stop, отменить таймер и прервать запрос. */
export function stopSessionRun(sessionId: string): boolean {
  const run = runs.get(sessionId);
  if (!run) return false;
  run.stop = true;
  try {
    run.cancelPaint?.();
  } catch {}
  try {
    run.controller?.abort();
  } catch {}
  return true;
}

/**
 * Идемпотентно закрыть ход. Повторный вызов (в том числе из finally после
 * finalize/onError) ничего не делает и возвращает false.
 */
export function finishSessionRun(sessionId: string, runId?: string): SessionRun | null {
  const run = runs.get(sessionId);
  if (!run) return null;
  if (runId && run.runId !== runId) return null;
  try {
    run.cancelPaint?.();
  } catch {}
  run.cancelPaint = null;
  run.controller = null;
  runs.delete(sessionId);
  emit();
  return run;
}

export function isSessionRunActive(sessionId?: string | null): boolean {
  return !!sessionId && runs.has(sessionId);
}

export function listSessionRuns(): SessionRun[] {
  return [...runs.values()];
}

export function listRunningSessionIds(): string[] {
  return [...runs.keys()];
}

/** Осиротел ли ход: нет контроллера/он прерван и тишина, либо общий таймаут. */
export function isSessionRunStale(run: SessionRun, now: number, staleMs: number): boolean {
  const silent = now - run.lastBeat;
  const noCtrl = !run.controller || run.controller.signal.aborted;
  return (noCtrl && silent > 5_000) || silent > staleMs;
}
