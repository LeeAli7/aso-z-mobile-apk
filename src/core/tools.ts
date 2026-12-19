/**
 * tools.ts — реестр тулов агента (как registry в Hermes).
 *
 * Модели объявляются JSON-Schema тулы в payload (`tools: [{type:"function",...}]`),
 * модель возвращает tool_calls, движок исполняет через handler и возвращает
 * результат модели сообщением {role:"tool"} — это и есть настоящий function calling.
 *
 * Тулы: run_command (терминал), read_file/write_file/list_files (vibe-ФС),
 * memory (память), todo (задачи), skill_view/skill_manage (навыки),
 * web_search (поиск), session_search (прошлые диалоги), delegate_task (субагенты).
 */
import { checkDangerousCommand, isLongRunningCommand, runCommandBackground, runCommandCapture, runtimeAvailable } from "./runtime";
import { runMemoryOps, memorySnapshot, MemoryOp } from "./memory";
import { runTodoOps, TodoOp } from "./todo";
import { listSkills, viewSkill, saveSkill, deleteSkill, resolveSkillsDir } from "./skills";
import { webSearch, formatSearchResults } from "./webSearch";
import { runDelegation, DelegateTask, formatDelegationResults } from "./delegation";
import { ASO_FILES_DIR, resolveFileToolPath } from "./filePaths";

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema параметров (properties/required). */
  parameters: Record<string, unknown>;
  /** Исполнение: возвращает строку-результат, которую увидит модель. */
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}

export interface ToolContext {
  /** Сессия, чей ход исполняет тул: к ней привязана карточка подтверждения. */
  sessionId?: string;
  projectId?: string;
  cwd?: string;
  /** Фоновая автозадача: ask-подтверждение недоступно, не ждём модалку. */
  background?: boolean;
  /** Сигнал отмены хода (кнопка «Стоп»): прерывает ask-подтверждение. */
  signal?: AbortSignal;
  /** Колбэк для длинных тулов (delegation) — статус в UI. */
  onProgress?: (msg: string) => void;
  model?: any;
}

const registry = new Map<string, ToolSpec>();

export function registerTool(spec: ToolSpec): void {
  registry.set(spec.name, spec);
}

/**
 * Переименование текущей сессии из инструмента агента.
 * ChatScreen подписывается на этот колбэк, пока сессия открыта.
 */
let sessionTitleSink: ((title: string) => void) | null = null;
let sessionTitleGet: (() => string) | null = null;
export function setSessionTitleGetter(fn: (() => string) | null): void {
  sessionTitleGet = fn;
}
export function setSessionTitleSink(fn: ((title: string) => void) | null): void {
  sessionTitleSink = fn;
}

export function getTool(name: string): ToolSpec | undefined {
  return registry.get(name);
}

/** OpenAI-формат тулов для payload.
 * Фаза 1: фильтр по включённым тулсетам — выключенные сеты модели не отдаём.
 * tools.ts не импортирует toolsets.ts напрямую (цикл) — фильтр через dynamic import,
 * при ошибке отдаём всё (fail-open, как раньше). Self-review/субагенты используют getToolDefsFor. */
export function getToolDefs(): Array<{ type: "function"; function: unknown }> {
  return [...registry.values()].map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

/** Асинхронная версия с тулсет-гейтом: только тулы включённых сетов. */
export async function getToolDefsGated(): Promise<Array<{ type: "function"; function: unknown }>> {
  const all = getToolDefs();
  try {
    const { enabledTools } = await import("./toolsets");
    const allowed = new Set(await enabledTools());
    // rename_session не должен пропадать из-за выключенного набора «память»:
    // агент обязан называть чат первым действием, иначе сессии безымянные.
    const always = new Set(["rename_session"]);
    return all.filter((t) => {
      const n = (t.function as { name: string }).name;
      return always.has(n) || allowed.has(n);
    });
  } catch {
    return all;
  }
}

/** Только выбранные тулы (whitelist — для self-improve/субагентов). */
export function getToolDefsFor(names: string[]): Array<{ type: "function"; function: unknown }> {
  return names
    .map((n) => registry.get(n))
    .filter((t): t is ToolSpec => !!t)
    .map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
}

export function toolNames(): string[] {
  return [...registry.keys()];
}

/** Известен ли такой инструмент — включая синонимы (bash/glob/write/…).
 * Нужен шагу инструментов: без него вызов `bash` считался «чужым именем»
 * и после трёх таких ход оставался вообще без инструментов — модель
 * начинала присылать код в чат вместо создания файла. */
export function isKnownTool(name: string): boolean {
  const n = String(name ?? "").toLowerCase();
  return registry.has(n) || ALIAS_NAMES.has(n);
}

/** Исполнить тул (Hermes: ошибки тоже возвращаются модели, агент продолжает).
 * Фаза 1: тулсет-гейт — тул выключенного сета не исполняется (модель могла
 * получить все дефы: ChatScreen зовёт синхронный getToolDefs()).
 * Фаза 2: approvals опасных команд + redact секретов в результате. */
/** Имена-синонимы: модели и чужие промпты зовут их вместо наших реальных тулов. */
export const ALIAS_NAMES = new Set([
  "bash", "shell", "sh", "exec", "terminal", "run_terminal_cmd",
  "glob", "find", "ls", "list_dir",
  "grep", "search_in_files", "rg",
  "read", "cat", "view", "read_file_part",
  "edit", "patch", "str_replace", "apply_patch",
  "write", "create_file", "save_file",
]);

function firstStr(a: Record<string, any>, keys: string[]): string {
  for (const k of keys) {
    const v = a?.[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function matchStr(a: Record<string, any>, re: RegExp): string {
  for (const [k, v] of Object.entries(a ?? {})) {
    if (typeof v === "string" && v.trim() && re.test(k)) return v;
  }
  return "";
}

/** Синонимы тулов из чужих промптов → наши реальные инструменты. */
function resolveAlias(
  name: string,
  args: Record<string, unknown>,
): { name: string; args: Record<string, unknown> } | null {
  const a = (args ?? {}) as Record<string, any>;
  const n = name.toLowerCase();
  const q = (v: string) => "'" + v.replace(/'/g, "'\\''") + "'";
  const pathOf = () =>
    firstStr(a, ["path", "file_path", "filepath", "file", "filename", "target", "name", "dir"]) ||
    matchStr(a, /path|file|dir/i);

  if (["bash", "shell", "sh", "exec", "terminal", "run_terminal_cmd"].includes(n)) {
    const command = String(a.command ?? a.cmd ?? a.script ?? a.input ?? a.bash ?? "");
    return command ? { name: "run_command", args: { command } } : null;
  }
  if (["glob", "find"].includes(n)) {
    const pat = String(a.pattern ?? a.glob ?? a.query ?? a.match ?? a.file_pattern ?? "");
    const base = String(a.path ?? a.dir ?? a.base ?? ".");
    if (!pat) return { name: "list_files", args: { path: base } };
    // python-глоб: корректно понимает ** и «папка/шаблон», в отличие от find -name
    const code =
      `import glob,os;` +
      `b=${JSON.stringify(base)};p=${JSON.stringify(pat)};` +
      `h=sorted(glob.glob(os.path.join(b,p),recursive=True)) or sorted(glob.glob(p,recursive=True));` +
      `print("\\n".join(h[:200]) or "ничего не найдено по шаблону "+p)`;
    return { name: "run_command", args: { command: `python3 -c ${JSON.stringify(code)}` } };
  }
  if (["list_dir", "ls"].includes(n)) {
    return { name: "list_files", args: { path: pathOf() || "." } };
  }
  if (["grep", "search_in_files", "rg"].includes(n)) {
    const pat = String(a.pattern ?? a.query ?? a.text ?? a.search ?? a.regex ?? "");
    if (!pat) return null;
    const path = String(a.path ?? a.dir ?? ".");
    return { name: "run_command", args: { command: `grep -rn ${q(pat)} ${q(path)} 2>/dev/null | head -80` } };
  }
  if (["read", "cat", "view", "read_file_part"].includes(n)) {
    const path = pathOf();
    return path ? { name: "read_file", args: { path } } : null;
  }
  if (["write", "create_file", "save_file"].includes(n)) {
    const path = pathOf();
    const content = String(a.content ?? a.text ?? a.data ?? a.body ?? "");
    return path && content ? { name: "write_file", args: { path, content } } : null;
  }
  if (["edit", "patch", "str_replace", "apply_patch"].includes(n)) {
    const path = pathOf();
    const oldT =
      a.old_string ?? a.old_str ?? a.old ?? a.old_text ?? a.find ?? a.search ?? a.from ??
      matchStr(a, /^(old|find|search|from|before)/i);
    const newT =
      a.new_string ?? a.new_str ?? a.new ?? a.new_text ?? a.replace ?? a.replacement ?? a.to ??
      a.with ?? matchStr(a, /^(new|repl|to$|with|after)/i);
    if (!path) return null;
    if (typeof newT === "string" && (typeof oldT !== "string" || oldT === "")) {
      // «перепиши файл целиком» — модели часто зовут edit без old_string
      return { name: "write_file", args: { path, content: newT } };
    }
    if (typeof oldT !== "string" || typeof newT !== "string") return null;
    // замена одного вхождения через python; строки в base64 — без проблем с кавычками
    const code =
      `import base64,sys;p=${JSON.stringify(path)};` +
      `o=base64.b64decode("${utf8ToBase64(oldT)}").decode();` +
      `n=base64.b64decode("${utf8ToBase64(newT)}").decode();` +
      `s=open(p,encoding="utf-8").read();` +
      `sys.exit("НЕ НАЙДЕНО: old_string отсутствует в файле") if o not in s else None;` +
      `open(p,"w",encoding="utf-8").write(s.replace(o,n,1));print("заменено 1 вхождение")`;
    return { name: "run_command", args: { command: `python3 -c ${JSON.stringify(code)}` } };
  }
  return null;
}

/** Возможные канонические имена вызова: сырое, разрешённый алиас и все
 * цели алиаса (без аргументов). Нужен для запретов вроде blockedTools, чтобы
 * `write`/`create_file` не обходили блок `write_file`. */
export function toolNameCandidates(name: string, args?: Record<string, unknown>): string[] {
  const n = String(name ?? "").toLowerCase();
  const out = new Set<string>([n]);
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const r = resolveAlias(n, args);
    if (r) out.add(r.name.toLowerCase());
    return [...out];
  }
  const staticTargets: Record<string, string[]> = {
    bash: ["run_command"], shell: ["run_command"], sh: ["run_command"],
    exec: ["run_command"], terminal: ["run_command"], run_terminal_cmd: ["run_command"],
    glob: ["list_files", "run_command"], find: ["list_files", "run_command"],
    ls: ["list_files"], list_dir: ["list_files"],
    grep: ["run_command"], search_in_files: ["run_command"], rg: ["run_command"],
    read: ["read_file"], cat: ["read_file"], view: ["read_file"], read_file_part: ["read_file"],
    write: ["write_file"], create_file: ["write_file"], save_file: ["write_file"],
    edit: ["write_file", "run_command"], patch: ["write_file", "run_command"],
    str_replace: ["write_file", "run_command"], apply_patch: ["write_file", "run_command"],
  };
  for (const t of staticTargets[n] ?? []) out.add(t);
  return [...out];
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<{ ok: boolean; result: string }> {
  // Модели (и старые системные промпты) зовут bash/glob/grep/edit — у нас таких
  // тулов нет, и агент тратил ход на «Tool ... does not exist». Переводим синонимы
  // в реальные инструменты вместо отказа.
  const requestedName = String(name);
  const alias = resolveAlias(name, args);
  const spec = registry.get(alias ? alias.name : name);
  if (!spec) {
    if (ALIAS_NAMES.has(name.toLowerCase())) {
      return {
        ok: false,
        result:
          `Тул '${name}' поддерживается как синоним, но не хватило аргументов. ` +
          `Поля: path, pattern, command, old_string/new_string, content. ` +
          `Проще вызвать напрямую: ${toolNames().join(", ")}.`,
      };
    }
    return {
      ok: false,
      result:
        `Tool '${name}' does not exist. Available tools: ${toolNames().join(", ")}. ` +
        `Синонимы (bash, glob, grep, read, edit, write, ls) тоже работают.`,
    };
  }
  if (alias) {
    name = alias.name;
    args = alias.args;
  }
  // ── Тулсет-гейт ──
  try {
    const { enabledTools } = await import("./toolsets");
    const allowed = await enabledTools();
    // rename_session — служебный и обещан «доступен всегда»; его нельзя терять
    // при выключенном тулсете memory, иначе модель зовёт его и получает отказ.
    if (name !== "rename_session" && !allowed.includes(name)) {
      return { ok: false, result: `Тулсет с тулом '${name}' выключен в настройках. Скажи пользователю включить его.` };
    }
  } catch {
    return {
      ok: false,
      result: "Не удалось проверить доступность тулсетов — вызов отклонён. Сообщи пользователю.",
    };
  }
  // ── Разрешения по типам: терминал / файлы / сеть (allow/ask/deny) ──
  try {
    const { checkToolPermission, permissionKindForTool } = await import("./permissions");
    // Алиасы bash/grep/glob могут выполняться через run_command: тогда нужен
    // гейт терминала (и файлов/сети), иначе terminal=deny обходится синонимом.
    const aliasedCommand = alias?.name === "run_command";
    const permName = aliasedCommand
      ? "run_command"
      : permissionKindForTool(requestedName)
        ? requestedName
        : name;
    const detail = String(
      (args as Record<string, unknown>)?.command ??
      (args as Record<string, unknown>)?.path ??
      (args as Record<string, unknown>)?.file_path ??
      (args as Record<string, unknown>)?.query ??
      "",
    );
    const decision = await checkToolPermission(permName, detail, {
      sessionId: ctx.sessionId,
      background: ctx.background === true,
      signal: ctx.signal,
    });
    if (!decision.ok) return { ok: false, result: decision.result ?? "Вызов запрещён настройками." };
  } catch {
    // Fail-closed: если сам гейт не смог отработать, инструмент не исполняем.
    return {
      ok: false,
      result:
        `Не удалось проверить разрешения для «${name}» — вызов отклонён. ` +
        `Сообщи пользователю: нужно открыть Настройки → Агент → Разрешения.`,
    };
  }
  // ── Approvals опасных команд (Hermes: approvals.mode) ──
  if (name === "run_command") {
    try {
      const { loadAgentConfig } = await import("./agentConfig");
      const cfg = await loadAgentConfig();
      const cmd = String((args as Record<string, unknown>)?.command ?? "");
      if (cfg.approvalsMode !== "off" && isDangerousCommand(cmd)) {
        const { loadSecurity } = await import("./security");
        const sec = await loadSecurity().catch(() => ({ confirmDangerous: true }) as { confirmDangerous: boolean });
        if (sec.confirmDangerous) {
          return { ok: false, result: `Опасная команда «${cmd.slice(0, 120)}» требует подтверждения пользователя (approvals: ${cfg.approvalsMode}). Спроси пользователя явно, выполнять ли её, и дождись согласия.` };
        }
      }
    } catch {}
  }
  try {
    const result = await spec.handler(args ?? {}, ctx);
    // ── Redact секретов (Hermes: security.redact_secrets, on by default) ──
    try {
      const { loadSecurity } = await import("./security");
      const sec = await loadSecurity().catch(() => ({ redactSecrets: true }) as { redactSecrets: boolean });
      if (sec.redactSecrets) return { ok: true, result: redactSecrets(result) };
    } catch {}
    return { ok: true, result };
  } catch (e: any) {
    return { ok: false, result: `Error in tool '${name}': ${String(e?.message || e)}` };
  }
}

/** Опасная команда (Hermes: destructive-flag): rm -rf, форматирование, сброс git. */
function isDangerousCommand(cmd: string): boolean {
  const c = cmd.trim().toLowerCase();
  if (!c) return false;
  return (
    /rm\s+(-[^ ]*r[^ ]*\s+(-[^ ]*\s+)*(\/|\*|~|\$home|\$prefix)|-rf?\s+\/)/.test(c) ||
    c.includes("mkfs") ||
    c.includes(":(){") ||
    /git\s+reset\s+--hard/.test(c) ||
    /git\s+clean\s+-f/.test(c) ||
    /del\s+\/[fs]/.test(c) ||
    /format\s+[a-z]:/.test(c)
  );
}

/** Замазать секреты в выводе (ключи, токены, Bearer). */
function redactSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(/(sk-[A-Za-z0-9_-]{8,})/g, "sk-***")
    .replace(/(ghp_[A-Za-z0-9_]{8,})/g, "ghp_***")
    .replace(/(gho_[A-Za-z0-9_]{8,})/g, "gho_***")
    .replace(/(xox[bap]-[A-Za-z0-9-]+)/g, "xox-***")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi, "$1***")
    .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*['"]?)([^'"\s,}]{8,})/gi, "$1***");
}

function firstArg(args: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    if (typeof args[k] === "string" && (args[k] as string).trim()) return (args[k] as string).trim();
  }
  return "";
}

/** UTF-8 → base64 без Buffer (RN-safe). */
export function utf8ToBase64(str: string): string {
  try {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  } catch {
    const b64 = btoa(
      unescape(encodeURIComponent(str).replace(/%([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))),
    );
    return b64;
  }
}

/* ── Тул: терминал ──────────────────────────────────────────────────────── */

registerTool({
  name: "run_command",
  description:
    "Выполнить команду в терминале на устройстве пользователя (встроенный Linux: основной режим — Termux с apt (apt update/apt install, репозиторий packages.termux.dev; apt видит путь /data/data/com.termux/files/usr через проot-маппер — это нормально), запасной — Alpine rootfs с apk (apk add). python3 уже установлен). Вывод команды вернётся как результат. Не запускай интерактивные программы " +
    "(vim, nano, top) — только однократные команды. Пакеты ставь штатным менеджером среды: в основном режиме это `apt install <пакет>` " +
    "(Termux, root-права есть; обновление списков — `apt update`), в запасном Alpine-режиме — `apk add <пакет>`. " +
    "Сначала проверь доступный менеджер: `command -v apt || command -v apk`. " +
    "Python-пакеты — `pip install <пакет>` (при отсутствии pip: `apt install python-pip` или `apk add py3-pip`). " +
    "Используй, когда нужно: проверить файлы/систему, установить пакет, собрать или запустить что-то, " +
    "прочитать результат выполнения. Команды выполняются по одной; дожидайся вывода. " +
    "Долгие процессы (дев-сервер, локальный холст, vite/next/http.server, watch-режим) НЕ жди: они не завершаются. " +
    "Для них передавай background=true — процесс поднимется в фоне, вернутся pid и первые строки вывода (порт/адрес). " +
    "Обычная команда ограничена тайм-аутом (по умолчанию 300 с, можно изменить через timeout_ms); " +
    "если команда не уложилась — она останавливается и возвращается честная ошибка, а не вечное ожидание.",
  parameters: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "Команда для выполнения (например: ls -la)",
      },
      cwd: {
        type: "string",
        description: "Рабочая директория (необязательно, по умолчанию корень ASO: /storage/emulated/0/Aso)",
      },
      background: {
        type: "boolean",
        description: "true — запустить как долгий процесс (сервер/холст/watch) и не ждать завершения",
      },
      timeout_ms: {
        type: "number",
        description: "Тайм-аут выполнения в миллисекундах (по умолчанию 120000, максимум 600000)",
      },
    },
    required: ["command"],
  },
  handler: async (args, ctx): Promise<string> => {
    const cmd = String(args.command ?? "").trim();
    if (!cmd) return "ошибка: пустая команда";
    if (!runtimeAvailable()) return "рантайм доступен только на Android";
    // Катастрофические команды не запускаем вообще (не диалог, а отказ):
    // агент не должен уметь форматировать диск или стирать корень.
    const danger = checkDangerousCommand(cmd);
    if (danger) {
      return `Команда заблокирована: ${danger}.\n$ ${cmd}\nЕсли это действительно нужно — выполни вручную в терминале приложения.`;
    }
    const cwdArg = args.cwd ? String(args.cwd) : ctx.cwd;

    // Долгие процессы: сервер/холст/watch никогда не завершаются сами.
    // Раньше такая команда держала чат в ожидании до сетевого тайм-аута и
    // «падала с ошибкой», хотя сервер был уже поднят. Теперь — в фон.
    const wantBg = args.background === true || isLongRunningCommand(cmd);
    if (wantBg) {
      const bg = await runCommandBackground(cmd, cwdArg);
      if (!bg.ok) {
        const detail = bg.output?.trim() || bg.error || "нет вывода";
        return `Не удалось запустить в фоне\n$ ${cmd}\n${detail.slice(0, 3000)}`;
      }
      const lines = bg.output
        ? `\nВывод (первые строки):\n${bg.output.slice(-2000)}`
        : "\nВывод пока пуст — процесс только стартовал.";
      return (
        `Процесс запущен в фоне и НЕ блокирует чат.\n` +
        `$ ${cmd}\n` +
        `pid: ${bg.pid ?? "?"}, сессия: ${bg.sessionId}\n` +
        (bg.ready ? "Готовность: сервер сообщил адрес/порт.\n" : "Готовность: пока не сообщил порт (возможен запуск).\n") +
        lines
      );
    }

    const timeout = Math.min(600_000, Math.max(5_000, Number(args.timeout_ms) || 300_000));
    const r = await runCommandCapture(cmd, ctx.projectId, cwdArg, 4000, timeout);
    if (r.ok) {
      const out = r.output?.trim();
      return out
        ? `Вывод команды: exit 0\n$ ${cmd}\n${out.slice(0, 6000)}`
        : `Команда выполнена (exit 0). Вывод пуст.\n$ ${cmd}`;
    }
    if (r.timedOut) {
      const partial = r.output?.trim();
      return (
        `Команда остановлена по тайм-ауту (${Math.round(timeout / 1000)} с) — похоже, это долгий процесс.\n` +
        `$ ${cmd}\n` +
        (partial ? `Что успело вывестись:\n${partial.slice(-2000)}\n` : "") +
        `Повтори с background=true, чтобы запустить её в фоне и не блокировать чат.`
      );
    }
    const detail = r.output?.trim() || r.error || `exit ${r.code}`;
    return `Команда не выполнена (exit ${r.code ?? -1})\n$ ${cmd}\n${detail.slice(0, 3000)}`;
  },
});

/* ── Тулы: файлы (ASO через терминал) ───────────────────────────────────── */

function envHome(prefix: string): string {
  return `${prefix}/home`;
}

registerTool({
  name: "list_files",
  description:
    "Список файлов в директории. Пользовательские папки не ограничены; " +
    "без пути — рабочая папка по умолчанию /storage/emulated/0/Aso/files.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "Путь к директории (абсолютный или относительный: Download/…, Documents/…, files/…; " +
          "без пути — Aso/files).",
      },
    },
  },
  handler: async (args, ctx): Promise<string> => {
    if (!runtimeAvailable()) return "рантайм доступен только на Android";
    const raw = String(args.path ?? "").trim();
    const res = resolveFileToolPath(raw || ASO_FILES_DIR);
    if (res.error) return res.error;
    const p = res.path!;
    const r = await runCommandCapture(`ls -la "${p}" 2>&1`, ctx.projectId, ctx.cwd);
    return r.ok ? (r.output?.trim() || "(пусто)").slice(0, 6000) : `ошибка: ${r.error || `exit ${r.code}`}`;
  },
});

registerTool({
  name: "read_file",
  description:
    "Прочитать содержимое файла (текст). Используй для кода, конфигов, заметок. Возвращает до 8000 символов.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "Путь к файлу. По умолчанию Aso/files (простое имя файла); явно названную пользователем " +
          "папку (абсолютный путь, Download/…, Documents/…) не заменяй.",
      },
    },
    required: ["path"],
  },
  handler: async (args, ctx): Promise<string> => {
    if (!runtimeAvailable()) return "рантайм доступен только на Android";
    const raw = String(args.path ?? "").trim();
    if (!raw) return "ошибка: нужен путь";
    const res = resolveFileToolPath(raw);
    if (res.error) return res.error;
    const p = res.path!;
    // limit=8000: иначе рантайм режет файл на 4000 и обещание «до 8000» не выполнялось
    const r = await runCommandCapture(`cat "${p}" 2>&1`, ctx.projectId, ctx.cwd, 8600);
    if (!r.ok) return `ошибка чтения: ${r.error || r.output || `exit ${r.code}`}`;
    const out = r.output ?? "";
    return out.length > 8000 ? out.slice(0, 8000) + `\n… (обрезано, всего ${out.length} симв.)` : out;
  },
});

registerTool({
  name: "write_file",
  description:
    "Создать или перезаписать файл с текстовым содержимым. Используй для кода, конфигов, заметок. " +
    "Передай содержимое в поле content (не экранируй переводы строк вручную).",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "Путь к файлу. По умолчанию Aso/files (простое имя файла); явно названную пользователем " +
          "папку (абсолютный путь, Download/…, Documents/…) не заменяй.",
      },
      content: {
        type: "string",
        description: "Полное содержимое файла.",
      },
    },
    required: ["path", "content"],
  },
  handler: async (args, ctx): Promise<string> => {
    if (!runtimeAvailable()) return "рантайм доступен только на Android";
    const raw = String(args.path ?? "").trim();
    if (!raw) return "ошибка: нужен путь";
    const content = String(args.content ?? "");
    const res = resolveFileToolPath(raw);
    if (res.error) return res.error;
    const p = res.path!;
    if (content.length > 200_000)
      return `ошибка: текст слишком большой (${encodeURIComponent(content).replace(/%[0-9A-F]{2}/g, "x").length} байт при лимите 200 000 символов)`;
    const b64 = utf8ToBase64(content);
    const r = await runCommandCapture(
      `mkdir -p "$(dirname "${p}")" && echo ${b64} | base64 -d > "${p}" && wc -c "${p}"`,
      ctx.projectId,
      ctx.cwd,
    );
    if (!r.ok) return `ошибка записи: ${r.error || r.output || `exit ${r.code}`}`;
    // wc -c даёт БАЙТЫ: для кириллицы они расходятся с символами вдвое,
    // раньше тул отвечал числом символов и это сбивало модель при сверке с ls -l
    const m = /(\d+)/.exec(String(r.output ?? ""));
    const bytes = m ? Number(m[1]) : content.length;
    return `Файл записан: ${p} (${bytes} байт, ${content.length} симв.).`;
  },
});

/* ── Тул: память ────────────────────────────────────────────────────────── */

registerTool({
  name: "rename_session",
  description:
    "Переименовать текущий чат. Доступно всегда. Давай короткое человеческое имя по теме разговора — " +
    "2–5 слов, без кавычек и точки, на языке диалога. Вызывай, когда тема стала ясной или сменилась, " +
    "а также если пользователь просит назвать/переименовать сессию.",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "Новое название сессии, 2–5 слов" },
    },
    required: ["title"],
  },
  handler: async (args): Promise<string> => {
    const title = String(args?.title ?? "").replace(/\s+/g, " ").replace(/^["'«»]+|["'«»]+$/g, "").trim();
    if (!title) return "Ошибка: пустое название.";
    if (!sessionTitleSink) return "Ошибка: активная сессия не найдена.";
    // Уже так называется — не дёргаем состояние и не плодим «переименований».
    const cur = String(sessionTitleGet?.() ?? "").trim();
    if (cur && cur.toLowerCase() === title.toLowerCase()) {
      return `Сессия уже называется «${cur}» — имя не меняю.`;
    }
    sessionTitleSink(title.slice(0, 60));
    return `Сессия переименована: ${title.slice(0, 60)}`;
  },
});

registerTool({
  name: "memory",
  description:
    "Память агента — РАБОТАЕТ, доступ всегда есть. Факты о пользователе хранятся в target=user, " +
    "рабочие заметки/конвенции — в target=memory. Используй, когда пользователь сообщил важный факт о себе " +
    "(имя, предпочтения, правила, проекты, окружение) — сохрани это, чтобы помнить в будущих сессиях. " +
    "Операции: add (добавить), replace (заменить по old_text), remove (удалить по old_text). " +
    "У replace: old_text — что заменить (можно копировать из list как есть, маркеры не мешают), " +
    "content — новый текст НА МЕСТЕ фрагмента, а не вся запись целиком. " +
    "list (показать, что уже записано). Можно передать массив операций в одном вызове.",
  parameters: {
    type: "object",
    properties: {
      operations: {
        type: "array",
        description: "Массив операций с памятью",
        items: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["add", "replace", "remove", "list"] },
            target: { type: "string", enum: ["user", "memory"], description: "куда: user=факты о пользователе, memory=заметки" },
            content: { type: "string", description: "Текст для add/replace" },
            old_text: {
              type: "string",
              description:
                "Фрагмент для поиска при replace/remove. Можно копировать прямо из списка — маркеры «- » и «1) » отбрасываются.",
            },
          },
          required: ["action"],
        },
      },
    },
    required: ["operations"],
  },
  handler: async (args): Promise<string> => {
    // Модели иногда присылают одну операцию верхним уровнем (action/content/…)
    // вместо массива — принимаем оба формата, иначе тул падал и агент решал,
    // что «память недоступна».
    let ops: MemoryOp[] = Array.isArray(args.operations)
      ? (args.operations as MemoryOp[])
      : Array.isArray(args.ops)
        ? (args.ops as MemoryOp[])
        : [];
    if (ops.length === 0 && typeof args.action === "string") {
      ops = [{
        action: args.action as MemoryOp["action"],
        target: args.target as MemoryOp["target"],
        content: args.content as string,
        old_text: args.old_text as string,
      }];
    }
    // list / пустой вызов — показать содержимое памяти
    const wantsList = ops.length === 0 || ops.some((o) => (o as any)?.action === "list");
    if (wantsList) {
      const snap = await memorySnapshot();
      return snap.trim()
        ? `Текущая память (доступ есть):\n${snap}`
        : "Память пуста. Можно записывать: memory {operations:[{action:\"add\",target:\"user\",content:\"...\"}]}.";
    }
    return runMemoryOps(ops);
  },
});

/* ── Тул: todo ──────────────────────────────────────────────────────────── */

registerTool({
  name: "todo",
  description:
    "Планировщик задач агента. Создавай задачи, когда пользователь просит что-то сделать позже или " +
    "когда работа состоит из нескольких шагов. Операции: add (создать с content), update (изменить статус по id: " +
    "pending/in_progress/completed/cancelled), remove (удалить по id), list (показать все).",
  parameters: {
    type: "object",
    properties: {
      operations: {
        type: "array",
        items: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["add", "update", "remove", "list"] },
            content: { type: "string", description: "Текст задачи для add" },
            id: { type: "string", description: "id задачи для update/remove" },
            status: { type: "string", enum: ["pending", "in_progress", "completed", "cancelled"] },
          },
          required: ["action"],
        },
      },
    },
    required: ["operations"],
  },
  handler: async (args): Promise<string> => {
    const ops = Array.isArray(args.operations) ? (args.operations as TodoOp[]) : [];
    return runTodoOps(ops);
  },
});

/* ── Тулы: навыки ───────────────────────────────────────────────────────── */

registerTool({
  name: "skill_view",
  description:
    "Просмотр навыков агента. Без аргументов — список всех навыков (имя + описание). " +
    "С аргументом name — полное содержимое навыка. Навыки = процедурная память: как делать класс задач. " +
    "Загружай навык, когда задача похожа на уже решённую ранее.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Имя навыка (необязательно: без него — список)" },
    },
  },
  handler: async (args): Promise<string> => {
    const name = String(args.name ?? "").trim();
    if (!name) {
      const list = await listSkills();
      if (list.length === 0) {
        // «Навыков нет» и «хранилище недоступно» — разные вещи: пустой список от
        // недоступного каталога раньше выдавался за норму и прятал поломку рантайма.
        const st = await resolveSkillsDir();
        if (!st.dir) {
          return (
            `Навыки недоступны: ${st.error ?? "каталог навыков не найден"}. ` +
            "Проверь доступ: run_command «ls -la $ASO_HOME $HOME/.aso $HOME/.skills»."
          );
        }
        return `Навыков пока нет (каталог ${st.dir} пуст). Создай первый через skill_manage после успешной задачи.`;
      }
      return "Доступные навыки:\n" + list.map((s) => `- ${s.name}: ${s.description}`).join("\n");
    }
    return viewSkill(name);
  },
});

registerTool({
  name: "skill_manage",
  description:
    "Управление навыками агента: создать/обновить (action=save) или удалить (action=delete). " +
    "После успешного выполнения сложной задачи (5+ шагов) сохрани подход как навык, чтобы не изобретать заново. " +
    "Имя: латиница/цифры/дефисы. Для save нужны: name, description (что делает, по чему искать), body (шаги/питфоллы).",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["save", "delete"] },
      name: { type: "string" },
      description: { type: "string" },
      body: { type: "string" },
    },
    required: ["action", "name"],
  },
  handler: async (args): Promise<string> => {
    const action = String(args.action ?? "");
    const name = String(args.name ?? "").trim();
    if (!name) return "ошибка: нужен name";
    if (action === "save") {
      return saveSkill(name, String(args.description ?? ""), String(args.body ?? ""));
    }
    if (action === "delete") return deleteSkill(name);
    return "ошибка: action должен быть save или delete";
  },
});

/* ── Тул: погода ────────────────────────────────────────────────────────── */

/** WMO-коды open-meteo → по-русски. */
const WMO: Record<number, string> = {
  0: "ясно", 1: "в основном ясно", 2: "переменная облачность", 3: "пасмурно",
  45: "туман", 48: "изморозь", 51: "лёгкая морось", 53: "морось", 55: "сильная морось",
  56: "ледяная морось", 57: "сильная ледяная морось", 61: "небольшой дождь", 63: "дождь",
  65: "сильный дождь", 66: "ледяной дождь", 67: "сильный ледяной дождь",
  71: "небольшой снег", 73: "снег", 75: "сильный снег", 77: "снежная крупа",
  80: "ливни", 81: "сильные ливни", 82: "очень сильные ливни",
  85: "снегопады", 86: "сильные снегопады", 95: "гроза", 96: "гроза с градом", 99: "сильная гроза с градом",
};

registerTool({
  name: "weather",
  description:
    "Погода сейчас и прогноз по городу (open-meteo, без ключей). " +
    "Используй вместо поиска, когда спрашивают про погоду/температуру/дождь: " +
    "вернёт текущую температуру, ощущаемую, влажность, ветер и прогноз по дням.",
  parameters: {
    type: "object",
    properties: {
      city: { type: "string", description: "Город, например «Москва» или «Saint Petersburg»" },
      days: { type: "number", description: "Сколько дней прогноза (1–7), по умолчанию 3" },
    },
    required: ["city"],
  },
  handler: async (args): Promise<string> => {
    const city = String(args.city ?? "").trim();
    if (!city) return "ошибка: пустой город";
    const days = Math.max(1, Math.min(7, Number(args.days) || 3));
    try {
      const g = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=ru&format=json`,
      );
      const gj: any = await g.json();
      const place = gj?.results?.[0];
      if (!place) return `город «${city}» не найден`;
      const f = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
          `&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,wind_speed_10m,weather_code` +
          `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
          `&timezone=auto&forecast_days=${days}`,
      );
      const w: any = await f.json();
      const cur = w?.current;
      if (!cur) return "сервис погоды не ответил";
      const where = [place.name, place.country].filter(Boolean).join(", ");
      const lines: string[] = [];
      lines.push(
        `${where} — сейчас ${Math.round(cur.temperature_2m)}°, ощущается ${Math.round(cur.apparent_temperature)}°, ` +
          `${WMO[cur.weather_code] ?? "код " + cur.weather_code}, влажность ${cur.relative_humidity_2m}%, ` +
          `ветер ${Math.round(cur.wind_speed_10m)} км/ч, осадки ${cur.precipitation} мм (${cur.time})`,
      );
      const d = w?.daily;
      if (d?.time) {
        for (let i = 0; i < d.time.length; i++) {
          lines.push(
            `${d.time[i]}: ${Math.round(d.temperature_2m_max[i])}…${Math.round(d.temperature_2m_min[i])}°, ` +
              `${WMO[d.weather_code[i]] ?? "код " + d.weather_code[i]}, осадки ${d.precipitation_probability_max[i]}%`,
          );
        }
      }
      return lines.join("\n");
    } catch (e: any) {
      return `ошибка погоды: ${String(e?.message || e)}`;
    }
  },
});

/* ── Тул: веб-поиск ─────────────────────────────────────────────────────── */

registerTool({
  name: "web_search",
  description:
    "Поиск в интернете (Bing RSS, DuckDuckGo, Brave/Tavily при наличии ключа; автопереключение). " +
      "Используй, когда нужны свежие факты, новости, документация, цены, " +
    "или когда не уверен в ответе. Возвращает до 5 результатов с заголовком, ссылкой и описанием.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Поисковый запрос" },
    },
    required: ["query"],
  },
  handler: async (args): Promise<string> => {
    const q = String(args.query ?? "").trim();
    if (!q) return "ошибка: пустой запрос";
    const r = await webSearch(q);
    if (!r.ok) return `Поиск не удался: ${r.error || "неизвестная ошибка"}`;
    return formatSearchResults(r.results);
  },
});

/* ── Тул: субагенты ─────────────────────────────────────────────────────── */

registerTool({
  name: "delegate_task",
  description:
    "Запустить субагентов для параллельной работы (как в Hermes). " +
    "Используй для независимых подзадач: собрать факты по нескольким темам, изучить несколько файлов, " +
    "сравнить варианты. Каждый субагент получает свою цель; результаты вернутся сводкой. " +
    "Максимум 6 задач, параллельно до 2. Субагенты работают без инструментов — только прямой ответ.",
  parameters: {
    type: "object",
    properties: {
      tasks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            goal: { type: "string", description: "Цель субагента (конкретная, самостоятельная задача)" },
            context: { type: "string", description: "Дополнительный контекст (необязательно)" },
          },
          required: ["goal"],
        },
      },
    },
    required: ["tasks"],
  },
  handler: async (args, ctx): Promise<string> => {
    const tasks = Array.isArray(args.tasks) ? (args.tasks as DelegateTask[]) : [];
    if (tasks.length === 0) return "ошибка: пустой список задач";
    if (!ctx.model) return "ошибка: делегирование недоступно в этом контексте";
    ctx.onProgress?.(`Запускаю ${Math.min(tasks.length, 6)} субагентов…`);
    const results = await runDelegation(ctx.model, tasks);
    return formatDelegationResults(results);
  },
});

/* ── Тул: снапшот памяти (системный, для diagnostics) ───────────────────── */

registerTool({
  name: "memory_snapshot",
  description:
    "Внутренний: показать текущий снапшот памяти (факты о пользователе, заметки). " +
    "Используется для проверки, что память работает.",
  parameters: { type: "object", properties: {}, required: [] },
  handler: async (): Promise<string> => {
    const snap = await memorySnapshot();
    return snap || "Память пуста.";
  },
});

/* ── Тул: поиск по прошлым диалогам (Hermes session_search) ─────────────── */

registerTool({
  name: "session_search",
  description:
    "Поиск по прошлым диалогам (названия сессий + текст сообщений). " +
    "Используй, когда пользователь ссылается на прошлый разговор.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Поисковый запрос" },
      limit: { type: "string", description: "Макс. результатов (по умолчанию 5)" },
    },
    required: ["query"],
  },
  handler: async (args): Promise<string> => {
    const q = String(args.query ?? "").trim();
    if (!q) return "ошибка: пустой запрос";
    const lim = Math.max(1, Math.min(20, parseInt(String(args.limit ?? "5"), 10) || 5));
    const { searchSessions } = await import("./sessions");
    const hits = await searchSessions(q, lim);
    if (!hits.length) return "Ничего не найдено.";
    return hits
      .map((s, i) => {
        const last = Array.isArray(s.messages) && s.messages.length
          ? String((s.messages[s.messages.length - 1] as any)?.content ?? "").slice(0, 200)
          : "";
        return `${i + 1}. ${s.name} (${new Date(s.updatedAt).toLocaleDateString()})${last ? `\n   …${last}` : ""}`;
      })
      .join("\n");
  },
});

/* ── MCP: подключённые серверы реально доступны агенту ───────────────
 * До этого `aso_mcp_servers` только хранился в настройках: агент о нём
 * не знал. Теперь можно посмотреть инструменты сервера и вызвать любой
 * из них (Streamable HTTP, JSON-RPC 2.0). */
registerTool({
  name: "mcp",
  description:
    "Работа с MCP-серверами из раздела «Коннекторы». action=list — список серверов, " +
    "action=tools — инструменты сервера (server_id), action=call — вызвать инструмент " +
    "(server_id, tool, args). Поддерживаются HTTP-серверы; stdio (npx/uvx) на телефоне недоступен.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", description: "list | tools | call" },
      server_id: { type: "string", description: "id сервера (из action=list)" },
      tool: { type: "string", description: "имя инструмента MCP" },
      args: { type: "object", description: "аргументы инструмента" },
    },
    required: ["action"],
  },
  handler: async (args): Promise<string> => {
    const { listMcpServers } = await import("./connectors");
    const action = String(args.action ?? "list");
    if (action === "list") {
      const list = await listMcpServers();
      if (!list.length) return "MCP-серверы не добавлены (Коннекторы → MCP-серверы).";
      return list
        .map((s) => `• ${s.name} [${s.id}] ${s.transport ?? "stdin"} ${s.enabled ? "вкл" : "выкл"} ${s.url ?? s.command ?? ""}`)
        .join("\n");
    }
    const id = String(args.server_id ?? "").trim();
    if (!id) return "ошибка: нужен server_id";
    const { mcpTools, mcpCall } = await import("./mcp");
    if (action === "tools") {
      const r = await mcpTools(id);
      if (!r.ok) return `ошибка: ${r.message}`;
      if (!r.tools.length) return "У сервера нет инструментов.";
      return r.tools.map((t) => `• ${t.name}${t.description ? " — " + t.description : ""}`).join("\n");
    }
    if (action === "call") {
      const tool = String(args.tool ?? "").trim();
      if (!tool) return "ошибка: нужен tool";
      const r = await mcpCall(id, tool, (args.args as Record<string, unknown>) ?? {});
      return r.ok ? (r.content || "готово") : `ошибка: ${r.message}`;
    }
    return "ошибка: action = list | tools | call";
  },
});
