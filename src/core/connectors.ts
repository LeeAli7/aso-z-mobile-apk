/**
 * connectors.ts — движок коннекторов (Hermes: platforms + MCP + webhooks).
 *
 * - platforms: Telegram-синхронизация (sync.ts) + статус провайдеров (providers.ts);
 * - MCP: реестр MCP-серверов (как Hermes mcp_servers в config.yaml) —
 *   add/list/test/remove; исполнение — через run_command в рантайме;
 * - webhooks: подписки на внешние события (как Hermes webhook subscribe) —
 *   add/list/test/remove; приём — через poll из UI или cron.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

export interface McpServer {
  id: string;
  name: string;
  /** 'stdio' (command+args) | 'http' (url). */
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  /** id записи встроенного каталога (если сервер добавлен из него). */
  catalogId?: string;
  enabled: boolean;
  createdAt: number;
}

export interface WebhookSub {
  id: string;
  name: string;
  events: string;
  prompt: string;
  deliver: string;
  enabled: boolean;
  createdAt: number;
}

const MCP_KEY = "aso_mcp_servers";
const WEBHOOK_KEY = "aso_webhooks";

function genId(prefix: string): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* ── MCP ─────────────────────────────────────────────────────── */

export async function listMcpServers(): Promise<McpServer[]> {
  try {
    const raw = await AsyncStorage.getItem(MCP_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    // Фаза 1: нормализация UI-формата {id,name,target} → движковый McpServer.
    return (arr as Array<Record<string, unknown>>).map((x) => normalizeMcp(x)).filter((s): s is McpServer => !!s);
  } catch {
    return [];
  }
}

/** UI-формат ConnectorsScreen: { id, name, target } где target = "cmd ..." или URL. */
export interface UiMcpServer {
  id: string;
  name: string;
  target: string;
}

function normalizeMcp(x: Record<string, unknown>): McpServer | null {
  if (!x || typeof x !== "object") return null;
  const id = String((x as { id?: unknown }).id ?? "");
  const name = String((x as { name?: unknown }).name ?? "").trim() || "MCP";
  if (!id) return null;
  // Движковый формат уже: transport поле есть
  const t = (x as { transport?: unknown }).transport;
  if (t === "stdio" || t === "http") return { ...(x as unknown as McpServer), id, name };
  // UI-формат: target строка — URL → http, иначе stdio-команда
  const target = String((x as { target?: unknown }).target ?? "").trim();
  const isUrl = /^https?:\/\//i.test(target);
  return {
    id,
    name,
    transport: isUrl ? "http" : "stdio",
    command: isUrl ? undefined : target || undefined,
    url: isUrl ? target : undefined,
    enabled: true,
    createdAt: typeof (x as { createdAt?: unknown }).createdAt === "number" ? (x as { createdAt: number }).createdAt : Date.now(),
  };
}

/** Движковые серверы → UI-формат (для обратной совместимости чтения). */
export function toUiMcp(list: McpServer[]): UiMcpServer[] {
  return list.map((s) => ({
    id: s.id,
    name: s.name,
    target: s.transport === "http" ? (s.url ?? "") : [s.command ?? "", ...(s.args ?? [])].join(" ").trim(),
  }));
}

async function saveMcp(list: McpServer[]): Promise<void> {
  try {
    await AsyncStorage.setItem(MCP_KEY, JSON.stringify(list.slice(0, 100)));
  } catch {}
}

/** Строгая запись для импорта/очистки: ошибка хранилища не должна выглядеть успехом. */
async function saveMcpStrict(list: McpServer[]): Promise<void> {
  await AsyncStorage.setItem(MCP_KEY, JSON.stringify(list.slice(0, 100)));
}

/** Последовательная очередь на запись списка MCP: add/remove/toggle не теряют
 *  изменения друг друга при быстрых параллельных действиях (read-modify-write). */
let mcpWriteTail: Promise<void> = Promise.resolve();
let mcpWiping = false;
function assertMcpWritable(): void {
  if (mcpWiping) throw new Error("Data wipe in progress");
}
function withMcpLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = mcpWriteTail.then(fn, fn);
  mcpWriteTail = run.then(() => undefined, () => undefined);
  return run;
}

/** Полная очистка MCP под тем же локом, что и запись: новые add/remove/toggle
 *  во время wipe отклоняются, а не воскрешают сервер после очистки. */
export async function wipeMcpStorage<T>(wipe: () => Promise<T>): Promise<T> {
  if (mcpWiping) throw new Error("Data wipe already in progress");
  mcpWiping = true;
  try {
    return await withMcpLock(async () => {
      await AsyncStorage.removeItem(MCP_KEY);
      return wipe();
    });
  } finally {
    mcpWiping = false;
  }
}

export async function addMcpServer(s: Omit<McpServer, "id" | "createdAt" | "enabled"> & { enabled?: boolean }): Promise<McpServer> {
  assertMcpWritable();
  return withMcpLock(async () => {
    const list = await listMcpServers();
    // Один тап из каталога идемпотентен: параллельный/повторный вызов
    // возвращает уже добавленный сервер, не создавая дубль.
    if (s.catalogId) {
      const existing = list.find((x) => x.catalogId === s.catalogId);
      if (existing) return existing;
    }
    const created: McpServer = {
      id: genId("m"),
      name: s.name.trim() || "MCP",
      transport: s.transport,
      command: s.command,
      args: s.args,
      url: s.url,
      headers: s.headers,
      catalogId: s.catalogId,
      enabled: s.enabled !== false,
      createdAt: Date.now(),
    };
    list.push(created);
    await saveMcp(list);
    return created;
  });
}

export async function removeMcpServer(id: string): Promise<boolean> {
  assertMcpWritable();
  return withMcpLock(async () => {
    const list = await listMcpServers();
    const next = list.filter((x) => x.id !== id);
    if (next.length === list.length) return false;
    await saveMcp(next);
    return true;
  });
}

export async function setMcpEnabled(id: string, enabled: boolean): Promise<boolean> {
  assertMcpWritable();
  return withMcpLock(async () => {
    const list = await listMcpServers();
    const s = list.find((x) => x.id === id);
    if (!s) return false;
    s.enabled = enabled;
    await saveMcp(list);
    return true;
  });
}

export async function replaceMcpServers(raw: unknown): Promise<void> {
  assertMcpWritable();
  await withMcpLock(async () => {
    await saveMcpStrict(Array.isArray(raw) ? (raw as McpServer[]) : []);
  });
}

export async function clearMcpServers(): Promise<void> {
  assertMcpWritable();
  await withMcpLock(async () => {
    await AsyncStorage.removeItem(MCP_KEY);
  });
}

/** Проверка MCP-сервера: stdio — бинарь в PATH; http — HEAD-запрос. */
export async function testMcpServer(id: string): Promise<{ ok: boolean; message: string }> {
  const list = await listMcpServers();
  const s = list.find((x) => x.id === id);
  if (!s) return { ok: false, message: "Сервер не найден" };
  try {
    if (s.transport === "http") {
      if (!s.url) return { ok: false, message: "Нет URL" };
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      try {
        const resp = await fetch(s.url, { method: "HEAD", signal: ctrl.signal });
        return { ok: resp.ok, message: resp.ok ? `HTTP ${resp.status}` : `HTTP ${resp.status}` };
      } finally {
        clearTimeout(timer);
      }
    }
    // stdio: проверяем наличие команды в рантайме
    const { runCommandCapture, runtimeAvailable } = await import("./runtime");
    if (!runtimeAvailable()) return { ok: false, message: "Рантайм доступен только на Android" };
    const bin = (s.command || "").trim().split(/\s+/)[0];
    if (!bin) return { ok: false, message: "Нет команды" };
    const r = await runCommandCapture(`command -v ${bin}`);
    return r.ok && r.output?.trim()
      ? { ok: true, message: r.output.trim() }
      : { ok: false, message: `«${bin}» не найден в PATH` };
  } catch (e: any) {
    return { ok: false, message: String(e?.message || e) };
  }
}

/* ── Webhooks ────────────────────────────────────────────────── */

export async function listWebhooks(): Promise<WebhookSub[]> {
  try {
    const raw = await AsyncStorage.getItem(WEBHOOK_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    // Фаза 1: нормализация UI-формата {id,name,events} → движковый WebhookSub.
    return (arr as Array<Record<string, unknown>>).map((x) => normalizeWebhook(x)).filter((w): w is WebhookSub => !!w);
  } catch {
    return [];
  }
}

/** UI-формат ConnectorsScreen: { id, name, events }. */
export interface UiWebhook {
  id: string;
  name: string;
  events: string;
}

function normalizeWebhook(x: Record<string, unknown>): WebhookSub | null {
  if (!x || typeof x !== "object") return null;
  const id = String((x as { id?: unknown }).id ?? "");
  const name = String((x as { name?: unknown }).name ?? "").trim() || "Webhook";
  if (!id) return null;
  // Движковый формат уже: prompt/deliver поля есть
  if ("prompt" in x || "deliver" in x) return { ...(x as unknown as WebhookSub), id, name };
  const events = String((x as { events?: unknown }).events ?? "").trim();
  return {
    id,
    name,
    events,
    prompt: "",
    deliver: "chat",
    enabled: true,
    createdAt: typeof (x as { createdAt?: unknown }).createdAt === "number" ? (x as { createdAt: number }).createdAt : Date.now(),
  };
}

/** Движковые вебхуки → UI-формат (для обратной совместимости чтения). */
export function toUiWebhooks(list: WebhookSub[]): UiWebhook[] {
  return list.map((w) => ({ id: w.id, name: w.name, events: w.events }));
}

async function saveWebhooks(list: WebhookSub[]): Promise<void> {
  try {
    await AsyncStorage.setItem(WEBHOOK_KEY, JSON.stringify(list.slice(0, 100)));
  } catch {}
}

export async function addWebhook(w: Omit<WebhookSub, "id" | "createdAt" | "enabled"> & { enabled?: boolean }): Promise<WebhookSub> {
  const list = await listWebhooks();
  const created: WebhookSub = {
    id: genId("w"),
    name: w.name.trim() || "Webhook",
    events: w.events.trim(),
    prompt: w.prompt.trim(),
    deliver: w.deliver.trim() || "chat",
    enabled: w.enabled !== false,
    createdAt: Date.now(),
  };
  list.push(created);
  await saveWebhooks(list);
  return created;
}

export async function removeWebhook(id: string): Promise<boolean> {
  const list = await listWebhooks();
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) return false;
  await saveWebhooks(next);
  return true;
}

export async function setWebhookEnabled(id: string, enabled: boolean): Promise<boolean> {
  const list = await listWebhooks();
  const w = list.find((x) => x.id === id);
  if (!w) return false;
  w.enabled = enabled;
  await saveWebhooks(list);
  return true;
}

/** Статус платформ для UI Коннекторов: Telegram-синхронизация + провайдеры. */
export async function platformsStatus(): Promise<{ telegram: { linked: boolean }; providers: { total: number; custom: number } }> {
  try {
    const SecureStore = await import("expo-secure-store");
    let linked = false;
    try {
      const tok = await SecureStore.getItemAsync("aso_token").catch(() => null);
      linked = !!tok;
    } catch {}
    const { listCustomProviders } = await import("./providers");
    const customs = await listCustomProviders().catch(() => []);
    return {
      telegram: { linked },
      providers: { total: customs.length, custom: customs.length },
    };
  } catch {
    return { telegram: { linked: false }, providers: { total: 0, custom: 0 } };
  }
}
