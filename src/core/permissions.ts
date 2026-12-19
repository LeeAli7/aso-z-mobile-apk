/**
 * permissions.ts — разрешения по типам инструментов (терминал / файлы / сеть).
 *
 * Настройка живёт в AgentConfig.permissions. Гейт стоит в executeTool, то есть
 * работает и для чата, и для крона, и для субагентов: при отказе модель получает
 * понятный ответ и не зацикливается.
 *
 * Терминал умеет читать/писать файлы и выходить в сеть, поэтому для команд
 * действуют все три категории: иначе files=deny обходился бы через run_command.
 *
 * ask — подтверждение перед вызовом (на web немодальный DOM-диалог, нативно
 * Alert). Диалог отменяется сигналом Стоп и ограничен approvalsTimeoutSec;
 * в фоне (крон) подтверждение недоступно, такой вызов отклоняется, а не зависает.
 * Сбой чтения/повреждённый конфиг — отказ (fail-closed), а не «всё можно».
 */
import { Alert, Platform } from "react-native";
import {
  loadAgentConfig,
  loadPermissionsStrict,
  type PermissionKind,
  type PermissionMode,
} from "./agentConfig";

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

type AskResult = "allow" | "deny" | "cancel" | "timeout";

/** Один диалог за раз: параллельные тулы не должны перекрывать Alert. */
let askChain: Promise<void> = Promise.resolve();

/** Web не умеет Alert.alert (react-native-web делает его пустышкой), а
 *  window.confirm блокирует поток: таймаут и Стоп не успевают сработать.
 *  Поэтому рисуем обычный DOM-диалог с теми же исходами allow/deny/cancel/timeout. */
function askWeb(title: string, message: string, signal: AbortSignal | undefined, timeoutMs: number): Promise<AskResult> {
  if (signal?.aborted) return Promise.resolve("cancel");
  const doc = (globalThis as unknown as { document?: any }).document;
  if (!doc || !doc.body) return Promise.resolve("deny");
  return new Promise<AskResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const overlay = doc.createElement("div");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);" +
      "display:flex;align-items:center;justify-content:center;padding:20px;" +
      "font-family:system-ui,-apple-system,sans-serif;";
    const box = doc.createElement("div");
    box.style.cssText =
      "max-width:420px;width:100%;background:#fff;color:#111;border-radius:16px;" +
      "padding:18px;box-shadow:0 18px 50px rgba(0,0,0,.35);";
    const heading = doc.createElement("div");
    heading.textContent = title;
    heading.style.cssText = "font-weight:700;font-size:16px;margin-bottom:10px;";
    const text = doc.createElement("div");
    text.textContent = message;
    text.style.cssText = "font-size:13.5px;line-height:1.45;white-space:pre-wrap;margin-bottom:16px;";
    const row = doc.createElement("div");
    row.style.cssText = "display:flex;gap:10px;justify-content:flex-end;";
    const deny = doc.createElement("button");
    deny.type = "button";
    deny.textContent = "Запретить";
    deny.style.cssText = "min-height:44px;padding:0 16px;border-radius:12px;border:1px solid #ccc;background:#fff;color:#111;font-size:14px;cursor:pointer;";
    const allow = doc.createElement("button");
    allow.type = "button";
    allow.textContent = "Разрешить";
    allow.style.cssText = "min-height:44px;padding:0 16px;border-radius:12px;border:0;background:#111;color:#fff;font-size:14px;cursor:pointer;";
    row.append(deny, allow);
    box.append(heading, text, row);
    overlay.append(box);

    const onKey = (e: any) => { if (e.key === "Escape") finish("deny"); };
    const onAbort = () => finish("cancel");
    function finish(v: AskResult) {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      doc.removeEventListener("keydown", onKey, true);
      signal?.removeEventListener("abort", onAbort);
      overlay.remove();
      resolve(v);
    }
    deny.addEventListener("click", () => finish("deny"));
    allow.addEventListener("click", () => finish("allow"));
    overlay.addEventListener("click", (e: any) => { if (e.target === overlay) finish("deny"); });
    doc.addEventListener("keydown", onKey, true);
    signal?.addEventListener("abort", onAbort, { once: true });
    doc.body.appendChild(overlay);
    timer = setTimeout(() => finish("timeout"), Math.max(10_000, timeoutMs));
    if (signal?.aborted) finish("cancel");
    try { allow.focus(); } catch {}
  });
}

function askNative(title: string, message: string, signal?: AbortSignal, timeoutMs = 120_000): Promise<AskResult> {
  if (signal?.aborted) return Promise.resolve("cancel");
  if (Platform.OS === "web") return askWeb(title, message, signal, timeoutMs);
  return new Promise<AskResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (v: AskResult) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(v);
    };
    const onAbort = () => finish("cancel");
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish("timeout"), Math.max(10_000, timeoutMs));
    try {
      Alert.alert(
        title,
        message,
        [
          { text: "Запретить", style: "cancel", onPress: () => finish("deny") },
          { text: "Разрешить", onPress: () => finish("allow") },
        ],
        { cancelable: true, onDismiss: () => finish("deny") },
      );
    } catch {
      finish("deny");
    }
  });
}

function askSerial(title: string, message: string, signal?: AbortSignal, timeoutMs?: number): Promise<AskResult> {
  const run = askChain.then(() => askNative(title, message, signal, timeoutMs));
  askChain = run.then(() => undefined, () => undefined);
  return run;
}

export interface PermissionDecision {
  ok: boolean;
  /** Текст отказа для модели; пусто, если вызов разрешён. */
  result?: string;
}

export interface PermissionCheckOptions {
  background?: boolean;
  signal?: AbortSignal;
}

/**
 * Проверить право на вызов тула. Для ask показывает подтверждение.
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

  const denied = kinds.filter((k) => perms[k] === "deny");
  if (denied.length) {
    return {
      ok: false,
      result:
        `Инструмент «${name}» запрещён настройками (${denied.map((k) => KIND_LABEL[k]).join(", ")}: запрещено). ` +
        `Не вызывай его и не обходи другими тулами; скажи пользователю, что доступ закрыт ` +
        `в Настройки → Агент → Разрешения.`,
    };
  }

  const asked = kinds.filter((k) => perms[k] === "ask");
  if (!asked.length) return { ok: true };
  const askedLabels = asked.map((k) => KIND_LABEL[k]).join(", ");

  if (options.background) {
    return {
      ok: false,
      result:
        `Инструмент «${name}» требует подтверждения (${askedLabels}: спрашивать), но автозадача ` +
        `выполняется в фоне без пользователя. Не повторяй вызов; сообщи, что нужно ` +
        `подтверждение или разрешение allow в Настройки → Агент → Разрешения.`,
    };
  }
  if (options.signal?.aborted) {
    return { ok: false, result: "Вызов отменён: ход остановлен пользователем." };
  }

  const short = detail.trim().slice(0, 180);
  let timeoutSec = 120;
  try {
    const cfg = await loadAgentConfig();
    if (Number.isFinite(cfg.approvalsTimeoutSec)) timeoutSec = cfg.approvalsTimeoutSec;
  } catch {}
  const verdict = await askSerial(
    `Разрешить ${askedLabels}?`,
    `Агент хочет вызвать «${name}»${short ? `:\n${short}` : ""}`,
    options.signal,
    Math.max(10, Math.min(600, timeoutSec)) * 1000,
  );
  if (verdict === "allow") return { ok: true };
  if (verdict === "cancel") {
    return { ok: false, result: "Вызов отменён: ход остановлен пользователем." };
  }
  if (verdict === "timeout") {
    return {
      ok: false,
      result:
        `Подтверждение для «${name}» не получено вовремя (${askedLabels}) — вызов отклонён. ` +
        `Не повторяй его без новой просьбы пользователя.`,
    };
  }
  return {
    ok: false,
    result:
      `Пользователь не разрешил вызов «${name}» (${askedLabels}: спрашивать). ` +
      `Не повторяй его без новой просьбы пользователя.`,
  };
}
