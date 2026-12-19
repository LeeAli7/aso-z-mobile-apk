/**
 * approvalNotify.ts — системное уведомление о запросе подтверждения
 * инструмента, когда человек вне приложения или запрос из другой сессии.
 *
 * В активной сессии вопрос уже показывает карточка в ленте; уведомление
 * дублирует кнопки Allow/Deny в шторке. Кнопки обрабатывает нативный
 * BroadcastReceiver и кладёт решение в SharedPreferences; этот модуль
 * опрашивает его и передаёт в resolveApproval. Очередь подтверждений
 * (approvals.ts) остаётся чистой и не зависит от react-native / нативного
 * модуля.
 */
import { AppState, PermissionsAndroid, Platform } from "react-native";
import { t, type Lang } from "../i18n";
import {
  getPendingApprovals,
  resolveApproval,
  subscribeApprovals,
  type ApprovalRequest,
} from "./approvals";
import { ensureNotifyPermission } from "./agentNotify";
import { redactSecrets } from "./security";
import {
  cancelApprovalNotify,
  canApprovalNotify,
  notifyApproval,
  onApprovalDecision,
  takeApprovalDecision,
} from "aso-runtime";

let lang: Lang = "ru";
let foregroundSessionId: string | null = null;
const shown = new Set<string>();
const showing = new Set<string>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let started = false;

function shouldNotify(req: ApprovalRequest): boolean {
  // «вне приложения» — AppState не active; «другая сессия» — запрос не из
  // открытой сейчас сессии. Автозадача (крон) без открытой сессии тоже сюда
  // попадает и живёт до таймаута/ответа.
  if (AppState.currentState !== "active") return true;
  if (!foregroundSessionId) return true;
  return req.sessionId !== foregroundSessionId;
}

function stopPoll(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** В одной сессии отвечать можно только на первую карточку — уведомления
 *  для хвоста очереди не показываем. */
function headIds(list: ApprovalRequest[]): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const req of list) {
    if (seen.has(req.sessionId)) continue;
    seen.add(req.sessionId);
    out.add(req.id);
  }
  return out;
}

/** Применить решение из уведомления один раз. Возвращает true, если запрос
 *  действительно закрыт. */
function applyDecision(id: string, fallback?: "once" | "deny"): boolean {
  const d = takeApprovalDecision(id) || fallback;
  if (d !== "once" && d !== "deny") return false;
  const ok = resolveApproval(id, d);
  if (ok) {
    shown.delete(id);
    cancelApprovalNotify(id);
    ensurePoll();
  }
  return ok;
}

function ensurePoll(): void {
  if (shown.size === 0) {
    stopPoll();
    return;
  }
  if (pollTimer === null) {
    pollTimer = setInterval(() => {
      const list = getPendingApprovals();
      const ids = new Set(list.map((r) => r.id));
      for (const id of Array.from(shown)) {
        if (!ids.has(id)) {
          cancelApprovalNotify(id);
          shown.delete(id);
          continue;
        }
        applyDecision(id);
      }
      ensurePoll();
    }, 500);
  }
}

function hide(id: string): void {
  if (shown.delete(id) || showing.has(id)) cancelApprovalNotify(id);
}

function bodyFor(req: ApprovalRequest): string {
  const detail = redactSecrets(String(req.detail ?? "")).replace(/\s+/g, " ").trim();
  const text = detail ? `${req.toolName}: ${detail}` : req.toolName;
  return text.length > 220 ? `${text.slice(0, 219).trimEnd()}…` : text;
}

function payload(req: ApprovalRequest): [string, string, string, string, string] {
  return [
    t(lang, "approval_title"),
    bodyFor(req),
    req.id,
    t(lang, "approval_allow_short"),
    t(lang, "approval_deny"),
  ];
}

async function showOne(req: ApprovalRequest): Promise<void> {
  if (shown.has(req.id) || showing.has(req.id)) return;
  if (!canApprovalNotify()) return;
  showing.add(req.id);
  try {
    const permitted = await ensureNotifyPermission();
    if (!permitted) return;
    const list = getPendingApprovals();
    const cur = list.find((r) => r.id === req.id);
    if (!cur || !headIds(list).has(cur.id) || !shouldNotify(cur)) return;
    if (notifyApproval(...payload(cur))) {
      shown.add(cur.id);
      ensurePoll();
    }
  } finally {
    showing.delete(req.id);
  }
}

function sync(forceRepost = false): void {
  const list = getPendingApprovals();
  const alive = new Set(list.map((r) => r.id));
  const heads = headIds(list);
  for (const id of Array.from(shown)) {
    if (!alive.has(id) || !heads.has(id)) hide(id);
  }
  for (const req of list) {
    // Хвост очереди той же сессии уведомлением подтвердить нельзя —
    // resolveApproval отклонит ответ, и запрос «зависнет». Покажем его,
    // когда он станет первым.
    if (!heads.has(req.id)) continue;
    if (applyDecision(req.id)) continue;
    if (!shouldNotify(req)) {
      if (shown.has(req.id)) hide(req.id);
      continue;
    }
    if (forceRepost && shown.has(req.id)) {
      // Вернулись в приложение, но запрос всё ещё из другой сессии:
      // обновляем уведомление. onlyAlertOnce не даёт лишней вибрации, а
      // смахнутое ранее уведомление появляется снова.
      notifyApproval(...payload(req));
    }
    void showOne(req);
  }
  ensurePoll();
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  subscribeApprovals(() => sync());
  // Кнопка в уведомлении приходит событием из нативного receiver. Это
  // единственный путь, работающий в фоне: React Native приостанавливает
  // setInterval, когда активность на паузе.
  onApprovalDecision((e) => {
    if (!e || typeof e.id !== "string") return;
    const d = e.decision === "once" || e.decision === "deny" ? e.decision : undefined;
    if (!d) return;
    applyDecision(e.id, d);
    sync();
  });
  AppState.addEventListener("change", (st) => {
    if (st === "active") sync(true);
    else sync();
  });
}

/**
 * Дойдёт ли запрос подтверждения до пользователя прямо сейчас:
 * либо его сессия открыта на экране (карточка в ленте), либо можно показать
 * системное уведомление с кнопками (нужны новый APK и разрешение Android 13+).
 * Нужно автозадаче, чтобы не ждать таймаут впустую, когда UI недоступен.
 */
export async function approvalRequestReachable(sessionId?: string): Promise<boolean> {
  if (AppState.currentState === "active" && sessionId && sessionId === foregroundSessionId) {
    return true;
  }
  if (Platform.OS !== "android" || !canApprovalNotify()) return false;
  if (Platform.Version < 33) return true;
  try {
    const perm = (PermissionsAndroid.PERMISSIONS as any).POST_NOTIFICATIONS as string;
    return await PermissionsAndroid.check(perm as any);
  } catch {
    return false;
  }
}

/** Обновляет контекст: открытая сессия и язык. Вызывается из ChatScreen. */
export function configureApprovalNotify(opts: {
  foregroundSessionId?: string | null;
  lang?: Lang;
}): void {
  ensureStarted();
  if (opts.foregroundSessionId !== undefined) foregroundSessionId = opts.foregroundSessionId;
  if (opts.lang) lang = opts.lang;
  sync();
}
