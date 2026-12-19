/**
 * approvals.ts — очередь подтверждений инструментов для UI.
 *
 * Схема взята из Hermes approval/gate.py: одно решение на запрос —
 * once (один раз), session (до конца сессии), always (навсегда для типа),
 * deny; плюс fail-closed исходы timeout и cancel (Стоп).
 *
 * Карточка живёт в ленте чата той сессии, чей ход ждёт ответа. Внутри одной
 * сессии запросы показываются строго по одному (второй ждёт первого), но
 * очереди разных сессий не блокируют друг друга: фоновая автозадача не
 * держит интерактивный чат. Таймер и Стоп считаются от создания запроса,
 * а не от момента показа, поэтому ожидание ограничено и в хвосте очереди.
 */
import type { PermissionKind } from "./agentConfig";

export type ApprovalDecision = "once" | "session" | "always" | "deny" | "timeout" | "cancel";

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  toolName: string;
  /** Какие типы прав нужно подтвердить (терминал/файлы/сеть). */
  kinds: PermissionKind[];
  /** Короткий точный объект: команда, путь или запрос. */
  detail: string;
  createdAt: number;
  expiresAt: number;
  /** Автозадача (крон): карточка помечена, ответа может не быть — таймаут. */
  background: boolean;
}

export interface ApprovalInput {
  sessionId?: string;
  toolName: string;
  kinds: PermissionKind[];
  detail?: string;
  timeoutMs: number;
  background?: boolean;
  signal?: AbortSignal;
}

interface PendingEntry {
  req: ApprovalRequest;
  resolve: (decision: ApprovalDecision) => void;
  timer: ReturnType<typeof setTimeout> | null;
  signal?: AbortSignal;
  onAbort?: () => void;
}

let pending: PendingEntry[] = [];
let snapshot: ApprovalRequest[] = [];
let seq = 0;
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = pending.map((e) => e.req);
  for (const cb of listeners) {
    try { cb(); } catch {}
  }
}

export function subscribeApprovals(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** Все ожидающие запросы (стабильный снимок для useSyncExternalStore). */
export function getPendingApprovals(): ApprovalRequest[] {
  return snapshot;
}

/** Первый ожидающий запрос: для сессии (если id передан) или общий. */
export function getPendingApproval(sessionId?: string): ApprovalRequest | null {
  if (sessionId === undefined) return snapshot[0] ?? null;
  return snapshot.find((r) => r.sessionId === sessionId) ?? null;
}

/** Есть ли у сессии ожидающий запрос — для бейджа в списке. */
export function hasPendingApproval(sessionId: string): boolean {
  return snapshot.some((r) => r.sessionId === sessionId);
}

function detach(entry: PendingEntry): void {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (entry.signal && entry.onAbort) {
    try { entry.signal.removeEventListener("abort", entry.onAbort); } catch {}
  }
  entry.signal = undefined;
  entry.onAbort = undefined;
}

function finish(entry: PendingEntry, decision: ApprovalDecision): void {
  const idx = pending.indexOf(entry);
  if (idx < 0) return;
  detach(entry);
  pending.splice(idx, 1);
  emit();
  entry.resolve(decision);
}

/** Ответ кнопкой карточки. Чужой/устаревший id и скрытый хвост очереди
 *  ничего не решают: отвечать можно только на первую карточку своей сессии. */
export function resolveApproval(id: string, decision: ApprovalDecision): boolean {
  const entry = pending.find((e) => e.req.id === id);
  if (!entry) return false;
  const firstOfSession = pending.find((e) => e.req.sessionId === entry.req.sessionId);
  if (firstOfSession !== entry) return false;
  finish(entry, decision);
  return true;
}

function present(input: ApprovalInput): Promise<ApprovalDecision> {
  if (input.signal?.aborted) return Promise.resolve("cancel");
  const timeoutMs = Math.max(1, Number(input.timeoutMs) || 120_000);
  const now = Date.now();
  const req: ApprovalRequest = {
    id: `apr_${now.toString(36)}_${(seq += 1).toString(36)}`,
    sessionId: String(input.sessionId ?? ""),
    toolName: String(input.toolName ?? ""),
    kinds: Array.isArray(input.kinds) && input.kinds.length ? [...input.kinds] : ["files"],
    detail: String(input.detail ?? "").trim().slice(0, 600),
    createdAt: now,
    expiresAt: now + timeoutMs,
    background: input.background === true,
  };
  return new Promise<ApprovalDecision>((resolve) => {
    const entry: PendingEntry = { req, resolve, timer: null };
    // Ставим в очередь и запускаем таймер сразу: время ожидания в хвосте
    // тоже ограничено, а Стоп снимает ещё не показанный запрос немедленно.
    pending.push(entry);
    entry.timer = setTimeout(() => finish(entry, "timeout"), timeoutMs);
    if (input.signal) {
      const onAbort = () => finish(entry, "cancel");
      entry.signal = input.signal;
      entry.onAbort = onAbort;
      input.signal.addEventListener("abort", onAbort, { once: true });
      if (input.signal.aborted) {
        finish(entry, "cancel");
        return;
      }
    }
    emit();
  });
}

/** Показать карточку и ждать решение (once/session/always/deny/timeout/cancel). */
export function showApproval(input: ApprovalInput): Promise<ApprovalDecision> {
  return present(input);
}
