/**
 * permissions.ts — разрешения по типам инструментов (терминал / файлы / сеть).
 *
 * Настройка живёт в AgentConfig.permissions. Гейт стоит в executeTool, то есть
 * работает и для чата, и для крона, и для субагентов: при отказе модель получает
 * понятный ответ и не зацикливается.
 *
 * Терминал умеет читать/писать файлы и выходить в сеть, поэтому для команд
 * действуют все три категории: иначе files=ask обходился бы через run_command.
 *
 * ask — подтверждение карточкой прямо в ленте своей сессии (Hermes approval:
 * once / session / always / deny). Карточка отменяется сигналом Стоп и
 * ограничена approvalsTimeoutSec; автозадача с таймаутом получает отказ, и в
 * результате крона видно, что именно отклонено и почему.
 * Сбой чтения/повреждённый конфиг — отказ (fail-closed), а не «всё можно».
 */
import {
  loadAgentConfig,
  loadPermissionsStrict,
  updatePermissions,
  type PermissionKind,
  type PermissionMode,
} from "./agentConfig";
import { showApproval, type ApprovalDecision } from "./approvals";
import { approvalRequestReachable } from "./approvalNotify";

/** Канонические имена тулов и синонимы → категория. Неизвестные не ограничены. */
const TOOL_KIND: Record<string, PermissionKind> = {
  run_command: "terminal",
  bash: "terminal",
  shell: "terminal",
  sh: "terminal",
  exec: "terminal",
  terminal: "terminal",
  run_terminal_cmd: "terminal",
  list_files: "files",
  read_file: "files",
  write_file: "files",
  skill_view: "files",
  skill_manage: "files",
  glob: "files",
  find: "files",
  ls: "files",
  list_dir: "files",
  grep: "files",
  search_in_files: "files",
  rg: "files",
  read: "files",
  cat: "files",
  view: "files",
  read_file_part: "files",
  write: "files",
  create_file: "files",
  save_file: "files",
  edit: "files",
  patch: "files",
  str_replace: "files",
  apply_patch: "files",
  web_search: "network",
  weather: "network",
  mcp: "network",
};

const KIND_LABEL: Record<PermissionKind, string> = {
  terminal: "терминал",
  files: "файлы",
  network: "сеть",
};

export function permissionKindForTool(name: string): PermissionKind | null {
  return TOOL_KIND[String(name ?? "").toLowerCase()] ?? null;
}

/** Какие категории затрагивает тул. Терминал — все три (см. шапку). */
function kindsForTool(name: string): PermissionKind[] {
  const kind = permissionKindForTool(name);
  if (!kind) return [];
  if (kind === "terminal") return ["terminal", "files", "network"];
  return [kind];
}

/** «В этой сессии»: выданные категории живут в памяти до перезапуска приложения. */
const sessionGrants = new Map<string, Set<PermissionKind>>();
const grantKey = (sessionId?: string): string =>
  (sessionId ? String(sessionId) : "") || "__default__";
function grantedInSession(sessionId: string | undefined, kind: PermissionKind): boolean {
  return !!sessionGrants.get(grantKey(sessionId))?.has(kind);
}
function grantSession(sessionId: string | undefined, kinds: PermissionKind[]): void {
  const key = grantKey(sessionId);
  const set = sessionGrants.get(key) ?? new Set<PermissionKind>();
  for (const k of kinds) set.add(k);
  sessionGrants.delete(key);
  sessionGrants.set(key, set);
  // Долгоживущий процесс: не копим гранты удалённых сессий без предела.
  while (sessionGrants.size > 200) {
    const oldest = sessionGrants.keys().next().value;
    if (oldest === undefined) break;
    sessionGrants.delete(oldest);
  }
}

/** Последний отказ хода по сессии — для результата автозадачи (крон). */
export interface ApprovalRefusal {
  toolName: string;
  kinds: PermissionKind[];
  reason: "denied" | "timeout" | "cancelled" | "save_failed";
  /** Короткая причина для строки результата крона. */
  message: string;
  at: number;
}
const refusals = new Map<string, ApprovalRefusal>();

function recordRefusal(
  sessionId: string | undefined,
  toolName: string,
  kinds: PermissionKind[],
  reason: ApprovalRefusal["reason"],
  message: string,
): void {
  refusals.delete(grantKey(sessionId));
  refusals.set(grantKey(sessionId), { toolName, kinds: [...kinds], reason, message, at: Date.now() });
  while (refusals.size > 200) {
    const oldest = refusals.keys().next().value;
    if (oldest === undefined) break;
    refusals.delete(oldest);
  }
}

export function clearApprovalRefusal(sessionId?: string): void {
  refusals.delete(grantKey(sessionId));
}

export function getApprovalRefusal(sessionId?: string): ApprovalRefusal | null {
  return refusals.get(grantKey(sessionId)) ?? null;
}

export interface PermissionDecision {
  ok: boolean;
  /** Текст отказа для модели; пусто, если вызов разрешён. */
  result?: string;
}

export interface PermissionCheckOptions {
  /** Сессия, чей ход вызывает тул: к ней привязана карточка и её бейдж. */
  sessionId?: string;
  /** Автозадача (крон): карточка помечена, без ответа — отказ по таймауту. */
  background?: boolean;
  signal?: AbortSignal;
}

function refusalFor(
  verdict: ApprovalDecision | "save_failed",
  name: string,
  kinds: PermissionKind[],
  askedLabels: string,
  timeoutSec: number,
  sessionId?: string,
): PermissionDecision {
  if (verdict === "deny") {
    recordRefusal(sessionId, name, kinds, "denied", `пользователь отклонил «${name}» (${askedLabels})`);
    return {
      ok: false,
      result:
        `Отклонено: пользователь не разрешил вызов «${name}» (${askedLabels}: спрашивать). ` +
        `Не повторяй его без новой просьбы пользователя.`,
    };
  }
  if (verdict === "timeout") {
    recordRefusal(
      sessionId,
      name,
      kinds,
      "timeout",
      `подтверждение «${name}» (${askedLabels}) не получено вовремя — таймаут ${timeoutSec} с`,
    );
    return {
      ok: false,
      result:
        `Отклонено: подтверждение для «${name}» не получено вовремя (${askedLabels}, таймаут ${timeoutSec} с). ` +
        `Не повторяй его без новой просьбы пользователя.`,
    };
  }
  if (verdict === "cancel") {
    recordRefusal(sessionId, name, kinds, "cancelled", `вызов «${name}» отменён — ход остановлен`);
    return { ok: false, result: "Вызов отменён: ход остановлен пользователем." };
  }
  recordRefusal(
    sessionId,
    name,
    kinds,
    "save_failed",
    `не удалось сохранить постоянное разрешение для «${name}»`,
  );
  return {
    ok: false,
    result:
      `Отклонено: не удалось сохранить постоянное разрешение для «${name}» (${askedLabels}). ` +
      `Разрешение не изменено; вызов не выполнен.`,
  };
}

/**
 * Проверить право на вызов тула. Для ask показывает карточку в ленте.
 * `detail` — короткая строка (команда/путь/запрос), чтобы человек понимал,
 * что именно разрешает.
 */
export async function checkToolPermission(
  name: string,
  detail = "",
  options: PermissionCheckOptions = {},
): Promise<PermissionDecision> {
  const kinds = kindsForTool(name);
  if (!kinds.length) return { ok: true };

  let perms: Record<PermissionKind, PermissionMode>;
  try {
    perms = await loadPermissionsStrict();
  } catch {
    return {
      ok: false,
      result:
        `Не удалось проверить разрешения для «${name}» (конфиг агента повреждён или хранилище ` +
        `недоступно) — вызов отклонён. Сообщи пользователю: нужно открыть Настройки → Агент и ` +
        `исправить/сбросить разрешения.`,
    };
  }

  // session-грант уже покрывает категорию; спросить надо только оставшиеся ask.
  // «Запретить» в модели больше нет: loadPermissionsStrict нормализует старый deny в ask.
  const asked = kinds.filter((k) => perms[k] === "ask" && !grantedInSession(options.sessionId, k));
  if (!asked.length) return { ok: true };
  const askedLabels = asked.map((k) => KIND_LABEL[k]).join(", ");

  if (options.signal?.aborted) {
    recordRefusal(options.sessionId, name, asked, "cancelled", `вызов «${name}» отменён — ход остановлен`);
    return { ok: false, result: "Вызов отменён: ход остановлен пользователем." };
  }

  // Автозадача: если её сессия не открыта и уведомление с кнопками показать
  // нельзя (старый APK, нет разрешения), не висим до таймаута впустую.
  if (options.background && !(await approvalRequestReachable(options.sessionId))) {
    const msg =
      `Автозадача не может получить подтверждение «${name}» (${askedLabels}): ` +
      `уведомления с кнопками недоступны. Вызов отклонён; включи уведомления в ` +
      `системных настройках или разреши категорию в Настройки → Агент → Разрешения.`;
    recordRefusal(options.sessionId, name, asked, "denied", msg);
    return { ok: false, result: msg };
  }

  let timeoutSec = 300;
  try {
    const cfg = await loadAgentConfig();
    if (Number.isFinite(cfg.approvalsTimeoutSec)) timeoutSec = cfg.approvalsTimeoutSec;
  } catch {}
  // Hermes: approvals.timeout по умолчанию 300 с, ожидание всегда конечно;
  // 10…600 с — безопасный предел, чтобы забытый вопрос не висел вечно.
  timeoutSec = Math.max(10, Math.min(600, timeoutSec));

  const verdict = await showApproval({
    sessionId: options.sessionId,
    toolName: name,
    kinds: asked,
    detail,
    timeoutMs: timeoutSec * 1000,
    background: options.background === true,
    signal: options.signal,
  });

  if (verdict === "once") return { ok: true };
  if (verdict === "session") {
    grantSession(options.sessionId, asked);
    return { ok: true };
  }
  if (verdict === "always") {
    try {
      await updatePermissions(asked, "allow");
      return { ok: true };
    } catch {
      return refusalFor("save_failed", name, asked, askedLabels, timeoutSec, options.sessionId);
    }
  }
  if (verdict === "deny" || verdict === "timeout" || verdict === "cancel") {
    return refusalFor(verdict, name, asked, askedLabels, timeoutSec, options.sessionId);
  }
  return { ok: false, result: `Отклонено: неизвестный ответ на подтверждение «${name}».` };
}
