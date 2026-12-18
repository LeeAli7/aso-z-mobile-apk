/**
 * MCP-клиент (Model Context Protocol) — минимальный, но настоящий.
 *
 * Раньше `aso_mcp_servers` только хранился: добавить сервер можно было,
 * а на работу агента это не влияло вообще. Здесь реальный JSON-RPC 2.0
 * поверх Streamable HTTP: initialize → tools/list → tools/call.
 *
 * Ограничение честное: stdio-серверы (npx/uvx) требуют долгоживущего
 * процесса — на телефоне их держать нечем, поэтому для них возвращаем
 * явную ошибку, а не тихий успех.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { fetch as expoFetch } from "expo/fetch";
import { t, type Lang } from "../i18n";
import { listMcpServers, McpServer } from "./connectors";
import { isBlockedUrl, loadSecurity } from "./security";

/** Язык интерфейса хранится в aso_lang; ошибки MCP показываются в UI и агенту. */
async function langNow(): Promise<Lang> {
  try {
    const v = await AsyncStorage.getItem("aso_lang");
    if (v === "ru" || v === "en") return v;
  } catch {}
  return "ru";
}

type JsonRpcResult = { result?: any; error?: { code: number; message: string } };
type McpTool = { name: string; description?: string };
type McpSession = { url: string; session?: string; tools: McpTool[] };
type RpcReply = { body: JsonRpcResult; session?: string; status: number };
type SessionReply =
  | { ok: true; session?: string; tools: McpTool[] }
  | { ok: false; message: string };

/** Успешный initialize + tools/list держим до перезапуска/ошибки сессии. */
const sessions = new Map<string, McpSession>();
/** Поколения: незавершённый initialize не должен воскресить кэш после restart/delete. */
const generations = new Map<string, number>();
let cacheEpoch = 0;

const genOf = (id: string) => generations.get(id) ?? 0;
const isStale = (id: string, epoch: number, gen: number) =>
  epoch !== cacheEpoch || genOf(id) !== gen;

/** Сбросить сохранённую сессию сервера (кнопка «Перезапуск» / удаление). */
export function mcpRestart(id?: string): void {
  if (id === undefined) {
    cacheEpoch++;
    sessions.clear();
    return;
  }
  sessions.delete(id);
  generations.set(id, genOf(id) + 1);
}

/** Удерживать MCP-изменения (импорт/очистка): новые вызовы не стартуют,
 *  а уже начатые инвалидируются; release снова сбрасывает кэш. */
let mcpSuspended = 0;
export function suspendMcp(): () => void {
  mcpSuspended++;
  mcpRestart();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    mcpSuspended = Math.max(0, mcpSuspended - 1);
    mcpRestart();
  };
}

/** Удалить только протухшую запись, не затирая свежую сессию другого вызова. */
function dropSession(id: string, session?: string): void {
  const cur = sessions.get(id);
  if (cur && cur.session === session) {
    sessions.delete(id);
    generations.set(id, genOf(id) + 1);
  }
}

/** Запомнить сессию; поколение не трогаем — иначе параллельные вызовы
 *  того же сервера ложно получат stale. Конфиг инвалидирует mcpRestart. */
function rememberSession(id: string, data: McpSession): void {
  sessions.set(id, data);
}

type Guard = { epoch: number; gen: number };
const guardAt = (id: string): Guard => ({ epoch: cacheEpoch, gen: genOf(id) });
const staleGuard = (id: string, g: Guard) => isStale(id, g.epoch, g.gen);

/** HTTP 404 — определённый Streamable HTTP признак потерянной сессии.
 *  Код в JSON-RPC теле и HTTP 410 могут быть ошибкой инструмента/апстрима
 *  после побочного эффекта, поэтому tools/call автоматически не повторяем. */
function sessionLost(reply: RpcReply): boolean {
  return reply.status === 404;
}

/** Ошибка сервера не должна раздувать строку статуса и озвучку без предела. */
function clipError(v: unknown): string {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
}

async function rpc(url: string, method: string, params: unknown, sessionId: string | undefined, lang: Lang): Promise<RpcReply> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const resp = await expoFetch(url, {
      method: "POST",
      signal: ctrl.signal,
      // expo/fetch умеет redirect:"manual" и на телефоне (в отличие от RN fetch).
      // Редирект мог бы увести Mcp-Session-Id на заблокированный хост.
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2024-11-05",
        ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
    });
    const sid = resp.headers.get("mcp-session-id") || undefined;
    if ((resp as any).type === "opaqueredirect" || (resp.status >= 300 && resp.status < 400)) {
      return {
        body: { error: { code: -1, message: t(lang, "mcp_redirect_unsupported") } },
        status: 0,
      };
    }
    const text = await resp.text();
    if (!resp.ok) {
      let msg = text.slice(0, 300);
      try {
        const j = JSON.parse(text);
        if (typeof j?.error?.message === "string" && j.error.message.trim()) msg = clipError(j.error.message);
      } catch {}
      return {
        body: { error: { code: resp.status, message: msg } },
        session: sid,
        status: resp.status,
      };
    }
    // Streamable HTTP может ответить SSE-потоком — берём последнюю data-строку
    const ctype = resp.headers.get("content-type") || "";
    let json: any = null;
    if (ctype.includes("text/event-stream")) {
      const line = text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .pop();
      if (line) json = JSON.parse(line.replace(/^data:\s*/, ""));
    } else {
      json = JSON.parse(text);
    }
    return { body: (json || {}) as JsonRpcResult, session: sid, status: resp.status };
  } finally {
    clearTimeout(timer);
  }
}

async function serverById(id: string): Promise<McpServer | null> {
  const list = await listMcpServers();
  return list.find((s) => s.id === id) ?? null;
}

function parseTools(json: JsonRpcResult): McpTool[] | null {
  const raw = json?.result?.tools;
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((t: any) => typeof t?.name === "string" && t.name.trim())
    .map((t: any) => ({
      name: t.name,
      ...(typeof t.description === "string" ? { description: t.description } : {}),
    }));
}

/** Один initialize на сервер/конфиг: параллельные холодные verify+call
 *  делят сессию, а не открывают две, затирающие друг друга на сервере. */
const openFlights = new Map<string, Promise<SessionReply>>();

async function openSessionOnce(s: McpServer, guard: Guard, lang: Lang): Promise<SessionReply> {
  if (staleGuard(s.id, guard)) return { ok: false, message: t(lang, "mcp_stale_check") };
  const init = await rpc(s.url!, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "aso-z", version: "1.5" },
  }, undefined, lang);
  if (init.body?.error) return { ok: false, message: `initialize: ${clipError(init.body.error.message)}` };
  if (!init.body?.result) return { ok: false, message: t(lang, "mcp_initialize_no_result") };
  if (staleGuard(s.id, guard)) return { ok: false, message: t(lang, "mcp_stale_check") };
  const list = await rpc(s.url!, "tools/list", {}, init.session, lang);
  if (list.body?.error) return { ok: false, message: `tools/list: ${clipError(list.body.error.message)}` };
  const tools = parseTools(list.body);
  if (!tools) return { ok: false, message: t(lang, "mcp_tools_no_list") };
  if (staleGuard(s.id, guard)) return { ok: false, message: t(lang, "mcp_stale_check") };
  rememberSession(s.id, { url: s.url!, session: init.session, tools });
  return { ok: true, session: init.session, tools };
}

function openSession(s: McpServer, guard: Guard, lang: Lang): Promise<SessionReply> {
  const key = `${s.id}\n${s.url}\n${guard.epoch}:${guard.gen}\n${lang}`;
  const inflight = openFlights.get(key);
  if (inflight) return inflight;
  let p: Promise<SessionReply>;
  p = openSessionOnce(s, guard, lang).finally(() => {
    if (openFlights.get(key) === p) openFlights.delete(key);
  });
  openFlights.set(key, p);
  return p;
}

/** Кэш только для того же URL: импорт бэкапа мог переписать конфиг под тем же id. */
function cachedFor(s: McpServer): McpSession | undefined {
  const cached = sessions.get(s.id);
  if (cached && cached.url !== s.url) {
    // Внешняя смена конфига (импорт бэкапа) сама бампает поколение через
    // mcpRestart([id]); здесь только убираем чужой кэш, не инвалидируя
    // собственную проверку нового URL.
    sessions.delete(s.id);
    return undefined;
  }
  return cached;
}

async function readySession(s: McpServer, fresh: boolean, guard: Guard, lang: Lang): Promise<SessionReply> {
  if (staleGuard(s.id, guard)) return { ok: false, message: t(lang, "mcp_stale_check") };
  const cached = cachedFor(s);
  if (!fresh && cached) return { ok: true, session: cached.session, tools: cached.tools };
  return openSession(s, guard, lang);
}

/** Перепроверить сервер после потери сессии: его могли выключить, удалить или внести в блок-лист. */
async function revalidateForRetry(id: string, lang: Lang): Promise<{ ok: true; s: McpServer; guard: Guard } | { ok: false; message: string }> {
  // Guard снимаем до чтений: иначе изменение конфига во время serverById()
  // само становится «новым поколением» и старая запись проходит проверку.
  const guard = guardAt(id);
  const s = await serverById(id);
  if (!s) return { ok: false, message: t(lang, "mcp_not_found") };
  if (!s.enabled) return { ok: false, message: t(lang, "mcp_disabled_named_short", { name: s.name }) };
  if (s.transport !== "http" || !s.url) return { ok: false, message: t(lang, "mcp_stdio_unavailable") };
  const sec = await loadSecurity();
  if (isBlockedUrl(s.url, sec.websiteBlocklist)) return { ok: false, message: t(lang, "mcp_domain_blocked") };
  if (staleGuard(id, guard)) return { ok: false, message: t(lang, "mcp_server_changed") };
  return { ok: true, s, guard };
}

/** Живая проверка: tools/list по текущей сессии; новую открываем только если её нет/протухла. */
async function verifySession(s: McpServer, guard: Guard, lang: Lang): Promise<SessionReply> {
  if (staleGuard(s.id, guard)) return { ok: false, message: t(lang, "mcp_stale_check") };
  const cached = cachedFor(s);
  if (!cached) return openSession(s, guard, lang);
  const list = await rpc(s.url!, "tools/list", {}, cached.session, lang);
  if (staleGuard(s.id, guard)) return { ok: false, message: t(lang, "mcp_stale_check") };
  if (sessionLost(list)) {
    dropSession(s.id, cached.session);
    const re = await revalidateForRetry(s.id, lang);
    if (!re.ok) return re;
    if (staleGuard(s.id, re.guard)) return { ok: false, message: t(lang, "mcp_server_changed") };
    // Пока шла перепроверка, параллельный вызов мог уже открыть новую сессию.
    const renewed = cachedFor(re.s);
    if (renewed) return { ok: true, session: renewed.session, tools: renewed.tools };
    return openSession(re.s, re.guard, lang);
  }
  if (list.body?.error) return { ok: false, message: `tools/list: ${clipError(list.body.error.message)}` };
  const tools = parseTools(list.body);
  if (!tools) return { ok: false, message: t(lang, "mcp_tools_no_list") };
  const cur = sessions.get(s.id);
  if (!cur || cur.session !== cached.session) return { ok: false, message: t(lang, "mcp_stale_check") };
  rememberSession(s.id, { url: s.url!, session: cached.session, tools });
  return { ok: true, session: cached.session, tools };
}

/** Общий доступ к серверу: список инструментов (кэш сессии / живая проверка / restart). */
export async function mcpTools(
  id: string,
  opts?: { fresh?: boolean; verify?: boolean },
): Promise<{ ok: boolean; message: string; tools: McpTool[] }> {
  const guard = guardAt(id);
  const lang = await langNow();
  if (mcpSuspended > 0) return { ok: false, message: t(lang, "mcp_server_changed"), tools: [] };
  const s = await serverById(id);
  if (!s) return { ok: false, message: t(lang, "mcp_not_found"), tools: [] };
  if (!s.enabled) return { ok: false, message: t(lang, "mcp_disabled_named", { name: s.name }), tools: [] };
  if (s.transport !== "http" || !s.url) {
    return {
      ok: false,
      message: t(lang, "mcp_stdio_unsupported", { name: s.name, command: s.command || "npx/uvx" }),
      tools: [],
    };
  }
  const sec = await loadSecurity();
  if (isBlockedUrl(s.url, sec.websiteBlocklist)) {
    return { ok: false, message: t(lang, "mcp_domain_blocked_url", { url: clipError(s.url) }), tools: [] };
  }
  try {
    const res = opts?.fresh
      ? await readySession(s, true, guard, lang)
      : opts?.verify
        ? await verifySession(s, guard, lang)
        : await readySession(s, false, guard, lang);
    if (!res.ok) return { ok: false, message: res.message, tools: [] };
    const okKey = res.tools.length === 1 ? "mcp_tools_ok_one" : "mcp_tools_ok";
    return { ok: true, message: t(lang, okKey, { n: res.tools.length, name: s.name }), tools: res.tools };
  } catch (e: any) {
    return { ok: false, message: clipError(e?.message || e), tools: [] };
  }
}

/** Вызов инструмента MCP-сервера. */
export async function mcpCall(
  id: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; message: string; content?: string }> {
  const guard = guardAt(id);
  const lang = await langNow();
  if (mcpSuspended > 0) return { ok: false, message: t(lang, "mcp_server_changed") };
  const s = await serverById(id);
  if (!s) return { ok: false, message: t(lang, "mcp_not_found") };
  if (!s.enabled) return { ok: false, message: t(lang, "mcp_disabled_named_short", { name: s.name }) };
  if (s.transport !== "http" || !s.url) return { ok: false, message: t(lang, "mcp_stdio_unavailable") };
  const sec = await loadSecurity();
  if (isBlockedUrl(s.url, sec.websiteBlocklist)) return { ok: false, message: t(lang, "mcp_domain_blocked") };
  try {
    const ready = await readySession(s, false, guard, lang);
    if (!ready.ok) return { ok: false, message: ready.message };
    // Инвалидация могла прийти, пока readySession ждал сеть: не отправляем
    // побочный tools/call по устаревшему URL/сессии.
    if (staleGuard(id, guard)) return { ok: false, message: t(lang, "mcp_server_changed") };
    const call = await rpc(s.url, "tools/call", { name: tool, arguments: args }, ready.session, lang);
    // tools/call может иметь побочный эффект, поэтому сам вызов не повторяем.
    // При явном HTTP 404 (сессия потеряна) лишь сбрасываем кэш: следующий
    // осознанный вызов откроет новую сессию.
    if (sessionLost(call) && !staleGuard(id, guard)) {
      dropSession(id, ready.session);
    }
    if (call.body?.error) return { ok: false, message: clipError(call.body.error.message) };
    const content = call.body?.result?.content;
    const text = Array.isArray(content)
      ? content.map((c: any) => (c?.type === "text" ? c.text : JSON.stringify(c))).join("\n")
      : JSON.stringify(call.body?.result ?? {});
    return { ok: !call.body?.result?.isError, message: tool, content: text };
  } catch (e: any) {
    return { ok: false, message: clipError(e?.message || e) };
  }
}
