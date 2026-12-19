/**
 * approvalRecovery.ts — чистое восстановление ходов, ждавших подтверждения
 * на момент смерти процесса. Без React Native/AsyncStorage — тестируется в Node.
 */
import type { ApprovalRequest } from "./approvals";

type Lang = "ru" | "en";

export interface RecoverableMsg {
  id?: string;
  role?: string;
  content?: unknown;
  streaming?: boolean;
  pending?: boolean;
  failed?: boolean;
  interrupted?: boolean;
  toolState?: "loading" | "done" | "error";
  toolOutput?: string;
}

export interface RecoverableSession {
  id: string;
  cron?: boolean;
  cronJobId?: string;
  messages: RecoverableMsg[];
  agentHistory?: unknown[];
  updatedAt?: number;
}

export interface CronRecoveryResult {
  jobId: string;
  result: string;
}

export interface ApprovalRecoveryResult {
  changed: boolean;
  cronResults: CronRecoveryResult[];
}

function noteFor(stale: ApprovalRequest[], lang: Lang): string {
  const first = stale[0];
  const detail = first?.detail ? ` (${first.detail})` : "";
  const tools = Array.from(new Set(stale.map((r) => r.toolName).filter(Boolean)));
  const tool = tools.join(", ") || first?.toolName || "tool";
  return lang === "en"
    ? `Turn closed: the app restarted while waiting to approve “${tool}”${detail}. The tool did not run. Repeat the request if you still need it.`
    : `Ход закрыт: приложение перезапустилось, пока ждало подтверждение «${tool}»${detail}. Инструмент не выполнялся. Повтори запрос, если он ещё нужен.`;
}

/**
 * Закрыть ходы, ждавшие подтверждения на момент смерти процесса.
 * Мутирует сессии (как recoverOnLoad): снимает «в полёте», убирает
 * auto-resume-метку interrupted, append-ит assistant-уведомление с причиной,
 * сбрасывает agentHistory, чтобы следующий ход не унёс висячий tool_call.
 */
export function closeInterruptedApprovals(
  sessions: RecoverableSession[],
  stale: ApprovalRequest[],
  lang: Lang = "ru",
): ApprovalRecoveryResult {
  if (!stale.length) return { changed: false, cronResults: [] };
  const bySession = new Map<string, ApprovalRequest[]>();
  for (const r of stale) {
    const key = String(r.sessionId ?? "");
    if (!key) continue;
    const arr = bySession.get(key) ?? [];
    arr.push(r);
    bySession.set(key, arr);
  }
  const cronResults: CronRecoveryResult[] = [];
  let changed = false;
  for (const s of sessions) {
    const mine = bySession.get(s.id);
    if (!mine?.length) continue;
    changed = true;
    for (const m of s.messages) {
      if (!m) continue;
      if (m.streaming) m.streaming = false;
      if (m.pending) m.pending = false;
      if (m.toolState === "loading") {
        m.toolState = "done";
        m.toolOutput =
          m.toolOutput ??
          (lang === "en" ? "(turn closed: the app restarted)" : "(ход закрыт: приложение перезапустилось)");
      }
    }
    for (let i = s.messages.length - 1; i >= 0; i--) {
      const m = s.messages[i];
      if (!m || m.role !== "user") continue;
      delete m.failed;
      delete m.interrupted;
      m.pending = false;
      break;
    }
    s.agentHistory = [];
    // id от первого запроса: повторное восстановление того же снимка
    // (падение до clearStaleApprovals) не добавит вторую заметку.
    const noteId = `approval-restart-${mine[0]?.id ?? `${Date.now().toString(36)}-${s.messages.length}`}`;
    if (!s.messages.some((m) => m?.id === noteId)) {
      s.messages.push({
        id: noteId,
        role: "assistant",
        content: noteFor(mine, lang),
      });
    }
    if (s.cron && s.cronJobId) {
      const reason = mine[0]?.toolName ? ` «${mine[0].toolName}»` : "";
      cronResults.push({
        jobId: s.cronJobId,
        result: `отклонено: приложение перезапустилось во время ожидания подтверждения${reason}`,
      });
    }
  }
  return { changed, cronResults };
}
