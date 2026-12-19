/**
 * web_search.ts — поиск в интернете для агента.
 *
 * Провайдеры идут цепочкой (порядок и включение — в настройках):
 *   Bing RSS (без ключа) → DuckDuckGo HTML (без ключа) → Brave API → Tavily API.
 * При DNS/сетевой ошибке, HTTP 4xx/5xx или пустом результате цепочка
 * переключается на следующего. Ключи Brave/Tavily лежат только в SecureStore
 * (раздельно для каждого провайдера). На Android запросы идут напрямую;
 * в web-превью поиск выключен: браузерная CORS-блокировка и отсутствие
 * приватного хранилища — проверять на телефоне.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { isBlockedUrl, loadSecurity } from "./security";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export type SearchProviderId = "bing" | "duckduckgo" | "brave" | "tavily";

export interface SearchProviderMeta {
  id: SearchProviderId;
  name: string;
  host: string;
  /** Официальный API по ключу. */
  keyRequired: boolean;
  /** Неофициальный парсинг без ключа — в UI помечается как нестабильный. */
  unstable: boolean;
  url: string;
}

export const SEARCH_PROVIDERS: SearchProviderMeta[] = [
  {
    id: "bing",
    name: "Bing RSS",
    host: "www.bing.com",
    keyRequired: false,
    unstable: true,
    url: "https://www.bing.com/search",
  },
  {
    id: "duckduckgo",
    name: "DuckDuckGo HTML",
    host: "html.duckduckgo.com",
    keyRequired: false,
    unstable: true,
    url: "https://html.duckduckgo.com/html/",
  },
  {
    id: "brave",
    name: "Brave Search API",
    host: "api.search.brave.com",
    keyRequired: true,
    unstable: false,
    url: "https://api.search.brave.com/res/v1/web/search",
  },
  {
    id: "tavily",
    name: "Tavily Search API",
    host: "api.tavily.com",
    keyRequired: true,
    unstable: false,
    url: "https://api.tavily.com/search",
  },
];

export const DEFAULT_SEARCH_ORDER: SearchProviderId[] = [
  "bing",
  "duckduckgo",
  "brave",
  "tavily",
];

export interface SearchConfig {
  order: SearchProviderId[];
  disabled: SearchProviderId[];
}

const CONFIG_KEY = "aso_search_config";
/** Старый общий JSON-блоб; оставлен только для миграции и полной очистки. */
const LEGACY_KEYS_KEY = "aso_search_keys";
const KEY_PREFIX = "aso_search_key_";
const KEY_IDS = ["brave", "tavily"] as const;
type KeyId = (typeof KEY_IDS)[number];
/** На web приватного хранилища нет — ключи вводятся только в приложении. */
export const SEARCH_AVAILABLE = Platform.OS !== "web";
const MAX_RESULTS = 5;
const TIMEOUT_MS = 12_000;
const UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36";

export type SearchAttemptStatus =
  | "ok"
  | "empty"
  | "http"
  | "dns"
  | "network"
  | "timeout"
  | "no_key"
  | "disabled"
  | "error";

export interface SearchAttempt {
  id: SearchProviderId;
  name: string;
  host: string;
  status: SearchAttemptStatus;
  /** Время запроса в мс (0 если провайдер пропущен). */
  durationMs: number;
  httpStatus?: number;
  resultsCount?: number;
  error?: string;
}

export interface WebSearchOutcome {
  ok: boolean;
  results: SearchResult[];
  error?: string;
  provider?: SearchProviderId;
  attempts: SearchAttempt[];
}

interface SearchFailure {
  status: SearchAttemptStatus;
  httpStatus?: number;
  message: string;
}

export type SearchKeys = Partial<Record<"brave" | "tavily", string>>;

function providerMeta(id: SearchProviderId): SearchProviderMeta {
  return SEARCH_PROVIDERS.find((p) => p.id === id) ?? SEARCH_PROVIDERS[0];
}

function validId(v: unknown): v is SearchProviderId {
  return v === "bing" || v === "duckduckgo" || v === "brave" || v === "tavily";
}

export function normalizeSearchConfig(input: unknown): SearchConfig {
  const raw = (input && typeof input === "object" ? input : {}) as Partial<SearchConfig>;
  const order: SearchProviderId[] = [];
  if (Array.isArray(raw.order)) {
    for (const id of raw.order) if (validId(id) && !order.includes(id)) order.push(id);
  }
  for (const id of DEFAULT_SEARCH_ORDER) if (!order.includes(id)) order.push(id);
  const disabled = Array.isArray(raw.disabled)
    ? raw.disabled.filter((id): id is SearchProviderId => validId(id))
    : [];
  return { order, disabled: [...new Set(disabled)] };
}

export async function loadSearchConfig(): Promise<SearchConfig> {
  try {
    const raw = await AsyncStorage.getItem(CONFIG_KEY);
    if (!raw) return normalizeSearchConfig(null);
    return normalizeSearchConfig(JSON.parse(raw));
  } catch {
    return normalizeSearchConfig(null);
  }
}

export async function saveSearchConfig(cfg: SearchConfig): Promise<SearchConfig> {
  const next = normalizeSearchConfig(cfg);
  await AsyncStorage.setItem(CONFIG_KEY, JSON.stringify(next));
  return next;
}

function keyStorageName(id: KeyId): string {
  return `${KEY_PREFIX}${id}`;
}

/** Перенести старый общий JSON в отдельные записи, не затирая уже сохранённые. */
async function migrateLegacyKeys(): Promise<void> {
  if (!SEARCH_AVAILABLE) return;
  const raw = await SecureStore.getItemAsync(LEGACY_KEYS_KEY);
  if (!raw) return;
  let parsed: any = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Битый старый blob не должен ломать уже существующие отдельные ключи.
    return;
  }
  for (const id of KEY_IDS) {
    const value = typeof parsed?.[id] === "string" ? parsed[id].trim() : "";
    if (!value) continue;
    const cur = await SecureStore.getItemAsync(keyStorageName(id));
    if (!cur?.trim()) await SecureStore.setItemAsync(keyStorageName(id), value);
  }
  await SecureStore.deleteItemAsync(LEGACY_KEYS_KEY);
}

/**
 * Строгое чтение: ошибка хранилища не превращается в «ключей нет» и не даёт
 * UI молча показать «нужен ключ». Ключи Brave/Tavily хранятся раздельно.
 */
export async function loadSearchKeysStrict(): Promise<SearchKeys> {
  if (!SEARCH_AVAILABLE) return {};
  let firstRead = false;
  const readOne = async (id: KeyId): Promise<[KeyId, string | undefined]> => {
    let value = await SecureStore.getItemAsync(keyStorageName(id));
    if (!value?.trim()) {
      firstRead = true;
      const legacy = await SecureStore.getItemAsync(LEGACY_KEYS_KEY).catch(() => null);
      if (legacy) {
        try {
          const parsed = JSON.parse(legacy);
          const old = typeof parsed?.[id] === "string" ? parsed[id].trim() : "";
          if (old) value = old;
        } catch {
          // старый формат повреждён — новые ключи всё равно читаются отдельно
        }
      }
    }
    return [id, value?.trim() || undefined];
  };
  const entries = await Promise.all(KEY_IDS.map(readOne));
  const out: SearchKeys = {};
  for (const [id, value] of entries) if (value) out[id] = value;
  // После успешного чтения переносим старые ключи и убираем блоб.
  if (firstRead) {
    try {
      await migrateLegacyKeys();
    } catch {
      // миграция не должна ломать уже прочитанные ключи
    }
  }
  return out;
}

/** Мягкое чтение для поиска: при сбое хранилища просто идём без ключевых провайдеров. */
export async function loadSearchKeys(): Promise<SearchKeys> {
  try {
    return await loadSearchKeysStrict();
  } catch {
    return {};
  }
}

export async function saveSearchKey(id: KeyId, key: string): Promise<SearchKeys> {
  if (!SEARCH_AVAILABLE) {
    throw new Error("Приватное хранилище ключей доступно только в приложении");
  }
  try {
    await migrateLegacyKeys();
  } catch {
    // не блокируем сохранение нового ключа, старый blob останется до повтора
  }
  const clean = key.trim();
  if (clean) await SecureStore.setItemAsync(keyStorageName(id), clean);
  else await SecureStore.deleteItemAsync(keyStorageName(id));
  return loadSearchKeysStrict();
}

export async function deleteSearchKey(id: KeyId): Promise<SearchKeys> {
  return saveSearchKey(id, "");
}

function truncate(s: string, n = 140): string {
  const x = s.replace(/\s+/g, " ").trim();
  return x.length > n ? x.slice(0, n) + "…" : x;
}

function isDnsError(msg: string): boolean {
  return /unknownhostexception|unable to resolve host|no address associated|err_name_not_resolved|enotfound|eai_again|dns/i.test(
    msg,
  );
}

function networkFailure(e: unknown, timedOut: boolean): SearchFailure {
  if (timedOut) return { status: "timeout", message: `таймаут ${Math.round(TIMEOUT_MS / 1000)} с` };
  const msg = String((e as any)?.message ?? e);
  if (isDnsError(msg)) return { status: "dns", message: `DNS не резолвит хост (${truncate(msg, 100)})` };
  return { status: "network", message: `сетевая ошибка (${truncate(msg, 100)})` };
}

function httpFailure(status: number): SearchFailure {
  return { status: "http", httpStatus: status, message: `HTTP ${status}` };
}

function emptyFailure(detail = "пустой результат"): SearchFailure {
  return { status: "empty", message: detail };
}

async function fetchWithTimeout<T>(
  url: string,
  init: RequestInit,
  read: (resp: Response) => Promise<T>,
): Promise<{ resp: Response; data: T | null }> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, TIMEOUT_MS);
  try {
    const resp = await fetch(url, { ...init, signal: ctrl.signal });
    if (!resp.ok) {
      // Тело ошибки не нужно; не ждём его и освобождаем соединение.
      try { await resp.body?.cancel(); } catch {}
      return { resp, data: null };
    }
    // Таймаут действует и на чтение тела (resp.text/json), а не только на заголовки.
    const data = await read(resp);
    return { resp, data };
  } catch (e) {
    const f = (e as any)?._failure as SearchFailure | undefined;
    if (f) throw e;
    throw Object.assign(new Error("fetch failed"), { _failure: networkFailure(e, timedOut) });
  } finally {
    clearTimeout(timer);
  }
}

function httpError(status: number): Error {
  return Object.assign(new Error("http"), { _failure: httpFailure(status) });
}

function failureFromError(e: unknown): SearchFailure {
  const f = (e as any)?._failure as SearchFailure | undefined;
  if (f) return f;
  return networkFailure(e, false);
}

function stripHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function bingSearch(q: string): Promise<SearchResult[]> {
  // Без mkt: с mkt=ru-RU Bing RSS в тестах отдавал пустой канал на русских запросах.
  const url = `https://www.bing.com/search?q=${encodeURIComponent(q)}&format=rss&setlang=ru`;
  const { resp, data } = await fetchWithTimeout(
    url,
    { headers: { "User-Agent": UA, Accept: "application/rss+xml, text/xml, */*" } },
    (r) => r.text(),
  );
  if (!resp.ok) throw httpError(resp.status);
  const xml = data ?? "";
  const out: SearchResult[] = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) && out.length < MAX_RESULTS) {
    const item = m[1];
    const title = item.match(/<title>([\s\S]*?)<\/title>/);
    const link = item.match(/<link>([\s\S]*?)<\/link>/);
    const desc = item.match(/<description>([\s\S]*?)<\/description>/);
    if (!link) continue;
    out.push({
      title: stripHtml((title?.[1] ?? "").replace(/<!\[CDATA\[|\]\]>/g, "")).slice(0, 200),
      url: stripHtml(link[1]).slice(0, 500),
      snippet: stripHtml((desc?.[1] ?? "").replace(/<!\[CDATA\[|\]\]>/g, "")).slice(0, 400),
    });
  }
  if (out.length === 0) throw Object.assign(new Error("empty"), { _failure: emptyFailure("Bing RSS пуст") });
  return out;
}

async function duckDuckGoSearch(q: string): Promise<SearchResult[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}&kl=ru-ru`;
  const { resp, data } = await fetchWithTimeout(
    url,
    { headers: { "User-Agent": UA, Accept: "text/html" } },
    (r) => r.text(),
  );
  if (!resp.ok) throw httpError(resp.status);
  const html = data ?? "";
  const results: SearchResult[] = [];
  const re = /<div class="result__body[^"]*">([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && results.length < MAX_RESULTS) {
    const block = m[1];
    const a = block.match(/<a[^>]*href="([^"]+)"[^>]*class="result__a"[^>]*>(.*?)<\/a>/);
    const sn = block.match(/<a[^>]*class="result__snippet"[^>]*>(.*?)<\/a>/);
    if (!a) continue;
    const url2 = decodeURIComponent(a[1].replace(/^\/\/duckduckgo\.com\/l\/\?uddg=/, ""));
    results.push({
      title: stripHtml(a[2]).slice(0, 200),
      url: (url2.startsWith("http") ? url2 : "https://" + url2.trim()).slice(0, 500),
      snippet: stripHtml(sn ? sn[1] : "").slice(0, 400),
    });
  }
  if (results.length === 0) {
    const loose = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/g;
    let lm: RegExpExecArray | null;
    while ((lm = loose.exec(html)) && results.length < MAX_RESULTS) {
      const url2 = decodeURIComponent(lm[1].replace(/^\/\/duckduckgo\.com\/l\/\?uddg=/, ""));
      results.push({
        title: stripHtml(lm[2]).slice(0, 200),
        url: (url2.startsWith("http") ? url2 : "https://" + url2.trim()).slice(0, 500),
        snippet: "",
      });
    }
  }
  if (results.length === 0) {
    throw Object.assign(new Error("empty"), { _failure: emptyFailure("DuckDuckGo HTML пуст") });
  }
  return results;
}

async function braveSearch(q: string, key: string): Promise<SearchResult[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${MAX_RESULTS}`;
  const { resp, data } = await fetchWithTimeout(
    url,
    { headers: { Accept: "application/json", "X-Subscription-Token": key, "User-Agent": UA } },
    async (r) => {
      try {
        return (await r.json()) as any;
      } catch {
        throw Object.assign(new Error("json"), {
          _failure: emptyFailure("Brave API вернул некорректный JSON"),
        });
      }
    },
  );
  if (!resp.ok) throw httpError(resp.status);
  const arr = Array.isArray(data?.web?.results) ? data.web.results : [];
  const out: SearchResult[] = arr
    .slice(0, MAX_RESULTS)
    .map((r: any) => ({
      title: stripHtml(String(r?.title ?? "")).slice(0, 200),
      url: String(r?.url ?? "").slice(0, 500),
      snippet: stripHtml(String(r?.description ?? "")).slice(0, 400),
    }))
    .filter((r: SearchResult) => r.url);
  if (out.length === 0) throw Object.assign(new Error("empty"), { _failure: emptyFailure("Brave API пуст") });
  return out;
}

async function tavilySearch(q: string, key: string): Promise<SearchResult[]> {
  const { resp, data } = await fetchWithTimeout(
    "https://api.tavily.com/search",
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        "User-Agent": UA,
      },
      body: JSON.stringify({ query: q, max_results: MAX_RESULTS, search_depth: "basic" }),
    },
    async (r) => {
      try {
        return (await r.json()) as any;
      } catch {
        throw Object.assign(new Error("json"), {
          _failure: emptyFailure("Tavily API вернул некорректный JSON"),
        });
      }
    },
  );
  if (!resp.ok) throw httpError(resp.status);
  const arr = Array.isArray(data?.results) ? data.results : [];
  const out: SearchResult[] = arr
    .slice(0, MAX_RESULTS)
    .map((r: any) => ({
      title: stripHtml(String(r?.title ?? "")).slice(0, 200),
      url: String(r?.url ?? "").slice(0, 500),
      snippet: stripHtml(String(r?.content ?? "")).slice(0, 400),
    }))
    .filter((r: SearchResult) => r.url);
  if (out.length === 0) throw Object.assign(new Error("empty"), { _failure: emptyFailure("Tavily API пуст") });
  return out;
}

async function runProvider(id: SearchProviderId, q: string, keys: SearchKeys): Promise<SearchResult[]> {
  if (id === "bing") return bingSearch(q);
  if (id === "duckduckgo") return duckDuckGoSearch(q);
  if (id === "brave") {
    const key = keys.brave?.trim();
    if (!key) {
      throw Object.assign(new Error("no_key"), {
        _failure: { status: "no_key", message: "нет ключа Brave" } as SearchFailure,
      });
    }
    return braveSearch(q, key);
  }
  const key = keys.tavily?.trim();
  if (!key) {
    throw Object.assign(new Error("no_key"), {
      _failure: { status: "no_key", message: "нет ключа Tavily" } as SearchFailure,
    });
  }
  return tavilySearch(q, key);
}

/** Человеко-понятное описание статуса (используется в UI и тексте ошибки). */
export function describeSearchAttempt(a: SearchAttempt): string {
  switch (a.status) {
    case "ok":
      return `ок, результатов ${a.resultsCount ?? 0}`;
    case "empty":
      return a.error || "пустой результат";
    case "http":
      return a.error || `HTTP ${a.httpStatus ?? "?"}`;
    case "dns":
      return a.error || "DNS не резолвит хост";
    case "network":
      return a.error || "сетевая ошибка";
    case "timeout":
      return a.error || "таймаут";
    case "no_key":
      return "нет ключа";
    case "disabled":
      return "выключен";
    default:
      return a.error || "ошибка";
  }
}

async function runAttempt(
  id: SearchProviderId,
  q: string,
  keys: SearchKeys,
  cfg: SearchConfig,
): Promise<SearchAttempt & { results?: SearchResult[] }> {
  const meta = providerMeta(id);
  const base: SearchAttempt = { id, name: meta.name, host: meta.host, status: "error", durationMs: 0 };
  if (cfg.disabled.includes(id)) return { ...base, status: "disabled" };
  if (!SEARCH_AVAILABLE) {
    return { ...base, status: "error", error: "поиск в web-превью недоступен — проверь на телефоне" };
  }
  if (meta.keyRequired && !(keys as any)[id]) return { ...base, status: "no_key" };
  const t0 = Date.now();
  try {
    const results = await runProvider(id, q, keys);
    return { ...base, status: "ok", durationMs: Date.now() - t0, resultsCount: results.length, results };
  } catch (e) {
    const f = failureFromError(e);
    return {
      ...base,
      status: f.status,
      durationMs: Date.now() - t0,
      httpStatus: f.httpStatus,
      error: f.message,
    };
  }
}

export interface SearchProbeHooks {
  /** Провайдер, которого проверяем прямо сейчас. */
  onStart?: (attempt: { id: SearchProviderId; name: string; host: string }) => void;
  /** Очередной провайдер проверен; можно показывать строки по мере готовности. */
  onAttempt?: (attempt: SearchAttempt) => void;
}

/** Проверка каждого провайдера по очереди (кнопка «Проверить поиск»). */
export async function testSearchProviders(
  query: string,
  cfgOverride?: SearchConfig,
  keysOverride?: SearchKeys,
  hooks?: SearchProbeHooks,
): Promise<SearchAttempt[]> {
  const q = query.trim() || "новости сегодня";
  const cfg = cfgOverride ?? (await loadSearchConfig());
  const keys = keysOverride ?? (await loadSearchKeys());
  const out: SearchAttempt[] = [];
  for (const id of cfg.order) {
    const meta = providerMeta(id);
    hooks?.onStart?.({ id, name: meta.name, host: meta.host });
    const r = await runAttempt(id, q, keys, cfg);
    const { results: _results, ...attempt } = r;
    out.push(attempt);
    hooks?.onAttempt?.(attempt);
  }
  return out;
}

export async function webSearch(query: string): Promise<WebSearchOutcome> {
  const q = query.trim();
  if (!q) return { ok: false, results: [], error: "пустой запрос", attempts: [] };
  if (!SEARCH_AVAILABLE) {
    return {
      ok: false,
      results: [],
      error: "Поиск недоступен в web-превью: браузер блокирует запросы (CORS), а приватного хранилища ключей нет. Проверь на телефоне.",
      attempts: [],
    };
  }
  const cfg = await loadSearchConfig();
  const keys = await loadSearchKeys();
  const sec = await loadSecurity();
  const attempts: SearchAttempt[] = [];

  for (const id of cfg.order) {
    if (cfg.disabled.includes(id)) continue;
    const r = await runAttempt(id, q, keys, cfg);
    const { results: raw, ...attempt } = r;
    attempts.push(attempt);
    if (r.status !== "ok" || !raw) continue;

    const allowed =
      sec.websiteBlocklist.length === 0
        ? raw
        : raw.filter((x) => !isBlockedUrl(x.url, sec.websiteBlocklist));
    if (allowed.length === 0) {
      const idx = attempts.length - 1;
      attempts[idx] = {
        ...attempts[idx],
        status: "empty",
        resultsCount: 0,
        error: "все результаты скрыты блок-листом сайтов",
      };
      continue;
    }
    return { ok: true, results: allowed, provider: id, attempts };
  }

  const tried = attempts.filter((a) => a.status !== "disabled" && a.status !== "no_key");
  if (tried.length === 0) {
    const skipped = attempts.map((a) => `${a.name}: ${describeSearchAttempt(a)}`).join("; ");
    return {
      ok: false,
      results: [],
      error: `нет доступных провайдеров поиска${skipped ? ` (${skipped})` : ""}`,
      attempts,
    };
  }
  const detail = tried
    .map((a) => `${a.name} (${a.host}) — ${describeSearchAttempt(a)}`)
    .join("; ");
  return { ok: false, results: [], error: `Не удалось выполнить поиск: ${detail}`, attempts };
}

/** Отформатировать результаты для модели. */
export function formatSearchResults(results: SearchResult[]): string {
  if (results.length === 0) return "Ничего не найдено.";
  return results
    .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet || ""}`.trim())
    .join("\n\n");
}
