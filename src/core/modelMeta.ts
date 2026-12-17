/**
 * Паспорт модели: окно контекста, потолок ответа и поддержка рассуждения.
 *
 * Источники по приоритету:
 *   1. «Контекст вручную» в расширенных настройках провайдера (только ctx);
 *   2. паспорт /models провайдера — TTL 6 часов, версия формата в записи;
 *   3. встроенный/фоново обновлённый снимок моделей (работает офлайн);
 *   4. проба: один заведомо огромный запрос с max_tokens=1, окно берём из
 *      текста ошибки (2K–10M). Лестницу размеров не шлём — это платно;
 *   5. не вышло — 32K, пометка unknown и запись провайдера/ошибки в лог.
 *
 * Пустые, битые и просроченные записи не храним; TTL проверяется при каждом
 * чтении (и из памяти, и с диска). Схема повторяет идеи OpenCode (MIT), код
 * написан заново; см. docs/THIRD_PARTY_NOTICES.md.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import { config } from "./env";
import { trace } from "./trace";
import { apiModelName, normalizeChatUrl, resolveModelId } from "./url";
import { anthropicHeaders, isAnthropic, messagesUrl } from "./anthropic";
import { geminiBase, geminiHeaders, isGemini } from "./gemini";
import { ensureSnapshotLoaded, lookupSnapshot, refreshSnapshotInBackground } from "./modelSnapshot";
import { parseContextWindowFromError, shortErrorText } from "./modelProbe";

export const META_FORMAT_VERSION = 2;
export const META_TTL = 6 * 60 * 60 * 1000;
export const FALLBACK_CONTEXT_TOKENS = 32768;
export const MANUAL_CONTEXT_MIN = 2048;
export const MANUAL_CONTEXT_MAX = 10_000_000;

const MAX_CONTEXT = 10_000_000;
const MIN_CONTEXT = 1024;
const MAX_OUT_LIMIT = 1_000_000;

export type MetaSource = "passport" | "snapshot" | "probe" | "fallback" | "manual";

export type ModelMeta = {
  /** Версия формата записи — старые/чужие записи не принимаем. */
  v: 2;
  /** Настоящее окно контекста, токенов. */
  ctx?: number;
  /** Потолок ответа, токенов. */
  maxOut?: number;
  /** Провайдер умеет рассуждение (reasoning_effort / thinking). */
  reasoning?: boolean;
  /** Когда проверяли (мс). */
  at: number;
  source?: MetaSource;
  /** Контекст неизвестен — показано безопасное значение 32K. */
  unknown?: boolean;
  /** Текст последней ошибки паспорта/пробы (без ключей). */
  error?: string;
  /** Провайдер (хост), к которому относилась ошибка. */
  provider?: string;
  /** Провайдер принял пробный огромный запрос — автоматом больше не шлём. */
  probeBlocked?: boolean;
};

export type MetaModel = {
  modelName: string;
  baseUrl: string;
  apiKey?: string | null;
  apiModel?: string;
  manualContextWindow?: number;
};

const META_SOURCES: MetaSource[] = ["passport", "snapshot", "probe", "fallback", "manual"];
const mem = new Map<string, ModelMeta>();
const networkInflight = new Map<string, Promise<PassportResult>>();
const probeInflight = new Map<string, Promise<ModelMeta>>();

export const metaKey = (m: { baseUrl: string; modelName: string }) => `${m.baseUrl}|${m.modelName}`;
const storeKey = (k: string) => `aso.meta.v${META_FORMAT_VERSION}.${k}`;

const positiveInt = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
};

const validCtx = (v: unknown): number | undefined => {
  const n = positiveInt(v);
  return n != null && n >= MIN_CONTEXT && n <= MAX_CONTEXT ? n : undefined;
};

const validMaxOut = (v: unknown): number | undefined => {
  const n = positiveInt(v);
  return n != null && n >= 1 && n <= MAX_OUT_LIMIT ? n : undefined;
};

export function isFreshMeta(m: ModelMeta | null | undefined, now = Date.now()): m is ModelMeta {
  if (!m || typeof m !== "object") return false;
  const age = now - Number(m.at);
  // Блокировка после принятого платного запроса живёт до ручного сброса
  // (или пока не появится настоящий паспорт), но всё равно проверяется тут.
  const ttl = m.probeBlocked ? 365 * 24 * 60 * 60 * 1000 : META_TTL;
  return Number.isFinite(age) && age >= -60_000 && age < ttl;
}

/** Проверка/очистка записи перед сохранением и после чтения. */
export function sanitizeMeta(raw: unknown, now = Date.now()): ModelMeta | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== META_FORMAT_VERSION) return null;
  const at = Number(r.at);
  if (!Number.isFinite(at) || at <= 0 || at > now + 60_000) return null;
  const out: ModelMeta = { v: META_FORMAT_VERSION, at: Math.floor(at) };

  if (r.ctx !== undefined && r.ctx !== null) {
    const ctx = validCtx(r.ctx);
    if (!ctx) return null;
    out.ctx = ctx;
  }
  if (r.maxOut !== undefined && r.maxOut !== null) {
    const maxOut = validMaxOut(r.maxOut);
    if (!maxOut) return null;
    out.maxOut = maxOut;
  }
  if (r.reasoning !== undefined) {
    if (typeof r.reasoning !== "boolean") return null;
    out.reasoning = r.reasoning;
  }
  if (r.probeBlocked !== undefined) {
    if (typeof r.probeBlocked !== "boolean") return null;
    if (r.probeBlocked) out.probeBlocked = true;
  }
  // Пустую запись не храним: нужен хотя бы один содержательный факт.
  if (
    out.ctx === undefined &&
    out.maxOut === undefined &&
    out.reasoning === undefined &&
    !out.probeBlocked
  ) return null;

  if (r.source !== undefined) {
    if (typeof r.source !== "string" || !META_SOURCES.includes(r.source as MetaSource)) return null;
    out.source = r.source as MetaSource;
  }
  if (r.unknown !== undefined) {
    if (typeof r.unknown !== "boolean") return null;
    out.unknown = r.unknown;
  }
  if (r.error !== undefined && r.error !== null) {
    if (typeof r.error !== "string") return null;
    if (r.error.trim()) out.error = r.error.slice(0, 500);
  }
  if (r.provider !== undefined && r.provider !== null) {
    if (typeof r.provider !== "string") return null;
    if (r.provider.trim()) out.provider = r.provider.slice(0, 160);
  }
  return out;
}

/** «200K» / «200 000» → 200000; пусто → undefined; бред → null. */
export function parseManualContextText(text: string): number | null | undefined {
  const clean = String(text ?? "").trim().replace(/[\s,_]/g, "");
  if (!clean) return undefined;
  const m = /^(\d+(?:\.\d+)?)([km])?$/i.exec(clean);
  if (!m) return null;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2]) n *= m[2].toLowerCase() === "m" ? 1_000_000 : 1_000;
  const value = Math.floor(n);
  if (value < MANUAL_CONTEXT_MIN || value > MANUAL_CONTEXT_MAX) return null;
  return value;
}

function manualContextOf(model: MetaModel): number | undefined {
  const n = positiveInt(model.manualContextWindow);
  return n != null && n >= MANUAL_CONTEXT_MIN && n <= MANUAL_CONTEXT_MAX ? n : undefined;
}

function providerLabel(model: { baseUrl: string }): string {
  const host = /^https?:\/\/([^/:?#]+)/i.exec(String(model.baseUrl || ""))?.[1];
  if (host) return host.toLowerCase();
  return String(model.baseUrl || "").replace(/[?#].*$/, "").slice(0, 120);
}

function readSaved(k: string): Promise<ModelMeta | null> {
  return (async () => {
    try {
      const raw = await AsyncStorage.getItem(storeKey(k));
      if (!raw) return null;
      let obj: unknown;
      try {
        obj = JSON.parse(raw);
      } catch {
        await AsyncStorage.removeItem(storeKey(k)).catch(() => {});
        return null;
      }
      const meta = sanitizeMeta(obj);
      if (!meta || !isFreshMeta(meta)) {
        await AsyncStorage.removeItem(storeKey(k)).catch(() => {});
        return null;
      }
      return meta;
    } catch {
      return null;
    }
  })();
}

async function saveMeta(k: string, meta: ModelMeta): Promise<ModelMeta | null> {
  const clean = sanitizeMeta(meta);
  if (!clean || !isFreshMeta(clean)) {
    mem.delete(k);
    await AsyncStorage.removeItem(storeKey(k)).catch(() => {});
    return null;
  }
  mem.set(k, clean);
  try {
    await AsyncStorage.setItem(storeKey(k), JSON.stringify(clean));
  } catch {
    // Память всё равно уже обновлена; следующий запрос не ждёт диск.
  }
  return clean;
}

/**
 * Семейства, у которых рассуждение есть по факту, хотя провайдер о нём молчит
 * (Groq не отдаёт supported_parameters). Нужно, чтобы ползунок не выглядел
 * «мёртвым» на gpt-oss/o3/claude-4.
 */
const REASONING_FAMILY: RegExp[] = [
  /gpt-oss/i,
  /(^|[^a-z])o[134](-|$|mini|preview)/i,
  /gpt-5/i,
  /claude-(?:[a-z]+-)?(3[.-]7|[4-9])/i,
  /gemini-(2\.[5-9]|3)/i,
  /deepseek-(r1|v3\.[12])/i,
  /qwq|qwen3|thinking|reasoner/i,
  /magistral|glm-4\.[5-9]|kimi-k2|minimax-m/i,
];

export function guessReasoning(id: string): boolean | undefined {
  if (!id) return undefined;
  return REASONING_FAMILY.some((r) => r.test(id)) ? true : undefined;
}

/** Разбор записи /models во все известные варианты полей. */
export function parseMeta(hit: any): ModelMeta | null {
  if (!hit || typeof hit !== "object") return null;
  const ctx =
    validCtx(hit.context_window) ??
    validCtx(hit.context_length) ??
    validCtx(hit.max_context_length) ??
    validCtx(hit.max_input_tokens) ??
    validCtx(hit.max_model_len) ??
    validCtx(hit.top_provider?.context_length);
  const maxOut =
    validMaxOut(hit.max_completion_tokens) ??
    validMaxOut(hit.max_output_tokens) ??
    validMaxOut(hit.top_provider?.max_completion_tokens);
  let reasoning: boolean | undefined;
  const params = hit.supported_parameters ?? hit.capabilities?.supported_parameters;
  if (Array.isArray(params)) reasoning = params.some((p: unknown) => /reason|thinking/i.test(String(p)));
  else if (typeof hit.capabilities?.reasoning === "boolean") reasoning = hit.capabilities.reasoning;
  else if (typeof hit.reasoning === "boolean") reasoning = hit.reasoning;
  // Провайдер молчит — смотрим на семейство модели.
  if (reasoning === undefined) reasoning = guessReasoning(String(hit.id ?? hit.name ?? ""));
  if (ctx === undefined && maxOut === undefined && reasoning === undefined) return null;
  return sanitizeMeta({
    v: META_FORMAT_VERSION,
    ctx,
    maxOut,
    reasoning,
    at: Date.now(),
    source: "passport",
  });
}

function mergeMeta(prev: ModelMeta | null | undefined, next: ModelMeta | null | undefined): ModelMeta | null {
  if (!prev && !next) return null;
  if (!prev) return next ?? null;
  if (!next) return prev;
  const out: ModelMeta = {
    v: META_FORMAT_VERSION,
    at: next.at || prev.at,
    source: next.source ?? prev.source,
    ctx: next.ctx ?? prev.ctx,
    maxOut: next.maxOut ?? prev.maxOut,
    // Явный запрет рассуждения (markNoReasoning) не перетираем повторным паспортом.
    reasoning: prev.reasoning === false ? false : next.reasoning ?? prev.reasoning,
  };
  if (prev.probeBlocked && next.ctx === undefined) out.probeBlocked = true;
  if (next.source === "fallback") {
    out.unknown = true;
    out.error = next.error ?? prev.error;
    out.provider = next.provider ?? prev.provider;
  } else if (next.ctx !== undefined) {
    // Успешный контекст снимает старую неизвестность и ошибку.
    if (next.unknown === true) out.unknown = true;
  } else {
    out.unknown = next.unknown ?? prev.unknown;
    out.error = next.error ?? prev.error;
    out.provider = next.provider ?? prev.provider;
  }
  return sanitizeMeta(out);
}

/** Синхронный снимок — для мест, где ждать сеть нельзя. */
function snapshotMeta(model: MetaModel): ModelMeta | null {
  const s = lookupSnapshot(model);
  if (!s) return null;
  return sanitizeMeta({
    v: META_FORMAT_VERSION,
    ctx: s.ctx,
    maxOut: s.maxOut,
    reasoning: s.reasoning,
    at: Date.now(),
    source: "snapshot",
  });
}

function finalizeMeta(meta: ModelMeta, manual?: number): ModelMeta {
  if (manual != null) {
    return {
      ...meta,
      v: META_FORMAT_VERSION,
      ctx: manual,
      source: "manual",
      unknown: false,
      error: undefined,
    };
  }
  if (meta.ctx === undefined) return { ...meta, ctx: FALLBACK_CONTEXT_TOKENS, unknown: true, source: "fallback" };
  return meta;
}

export function fallbackMeta(model: MetaModel, error?: string): ModelMeta {
  return {
    v: META_FORMAT_VERSION,
    ctx: FALLBACK_CONTEXT_TOKENS,
    at: Date.now(),
    source: "fallback",
    unknown: true,
    error: error ? shortErrorText(error) : undefined,
    provider: providerLabel(model),
  };
}

/**
 * Уже известный паспорт (без сети) — для синхронных мест вроде бюджета.
 * Если паспорта ещё нет, отдаём безопасные 32K с пометкой unknown, а не
 * подставляем миллион: иначе первый запрос получил бы max_tokens = окно.
 */
export function peekMeta(model: MetaModel): ModelMeta {
  const k = metaKey(model);
  const manual = manualContextOf(model);
  const hit = mem.get(k);
  if (hit) {
    if (!isFreshMeta(hit)) {
      mem.delete(k);
      void AsyncStorage.removeItem(storeKey(k)).catch(() => {});
    } else {
      return finalizeMeta(hit, manual);
    }
  }
  const snap = snapshotMeta(model);
  if (snap) return finalizeMeta(snap, manual);
  if (manual != null) {
    return { v: META_FORMAT_VERSION, ctx: manual, at: Date.now(), source: "manual" };
  }
  return fallbackMeta(model);
}

/** Провайдер отверг reasoning_effort — больше не шлём и говорим об этом в UI. */
export function markNoReasoning(model: MetaModel): void {
  const k = metaKey(model);
  const hit = mem.get(k);
  let prev: ModelMeta | undefined = hit && isFreshMeta(hit) ? hit : undefined;
  if (!prev) prev = snapshotMeta(model) ?? undefined;
  const nextRaw: ModelMeta = {
    ...(prev ?? { v: META_FORMAT_VERSION, at: Date.now(), source: "passport" }),
    v: META_FORMAT_VERSION,
    reasoning: false,
    at: Date.now(),
    // Снимок — не паспорт: при первом же успешном /models заменится.
    source: prev?.source === "snapshot" ? "passport" : prev?.source ?? "passport",
  };
  const next = sanitizeMeta(nextRaw);
  if (!next) return;
  mem.set(k, next);
  void AsyncStorage.setItem(storeKey(k), JSON.stringify(next)).catch(() => {});
}

/** Сброс кэша паспорта/пробы для всех моделей провайдера (кнопка «Сбросить»). */
export async function invalidateProviderMeta(
  providerId: string,
  baseUrl: string,
  models: { name: string }[],
): Promise<void> {
  const base = normalizeChatUrl(baseUrl);
  for (const m of models ?? []) {
    const k = metaKey({ baseUrl: base, modelName: `${providerId}:${m.name}` });
    mem.delete(k);
    await AsyncStorage.removeItem(storeKey(k)).catch(() => {});
  }
}

type PassportResult = { meta: ModelMeta | null; error?: string };

/** Окно Claude по семейству: Anthropic лимиты в /v1/models не отдаёт. */
function anthropicCtx(id: string): number {
  const m = String(id || "").toLowerCase();
  if (/claude-(sonnet|opus)-4|claude-[a-z-]*4[.-]/.test(m)) return 200000; // 1M только по beta-заголовку
  return 200000;
}

/** Список моделей Google: /v1beta/models, другие имена полей. */
async function googleMeta(model: MetaModel, id: string): Promise<PassportResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const raw = String(model.baseUrl || "");
    const origin = (raw.match(/^https?:\/\/[^/]+/) ?? ["https://generativelanguage.googleapis.com"])[0];
    const ver = /\/(v1beta|v1alpha|v1)(\/|$)/.exec(raw)?.[1] ?? "v1beta";
    const key = model.apiKey ?? "";
    const url = `${origin}/${ver}/models`;
    const resp = await fetch(url, {
      headers: { Accept: "application/json", ...(key ? { "x-goog-api-key": key } : {}) },
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { meta: null, error: `Google /models HTTP ${resp.status}: ${shortErrorText(body)}` };
    }
    const json: any = await resp.json();
    const list: any[] = Array.isArray(json?.models) ? json.models : [];
    const hit =
      list.find((m) => String(m?.name ?? "").replace(/^models\//, "") === id) ??
      list.find((m) => String(m?.name ?? "").endsWith(`/${id}`));
    if (!hit) return { meta: null, error: `Google /models: модель ${id} не найдена` };
    const meta = sanitizeMeta({
      v: META_FORMAT_VERSION,
      ctx: validCtx(hit.inputTokenLimit),
      maxOut: validMaxOut(hit.outputTokenLimit),
      reasoning:
        hit.thinking === true || typeof hit.thinking === "object"
          ? true
          : /gemini-(2\.[5-9]|3)/i.test(id)
            ? true
            : guessReasoning(id),
      at: Date.now(),
      source: "passport",
    });
    return meta ? { meta } : { meta: null, error: "Google /models не сообщил лимиты модели" };
  } catch (e: any) {
    return { meta: null, error: `Google /models: ${String(e?.message ?? e)}` };
  } finally {
    clearTimeout(timer);
  }
}

function maybeProxy(url: string): string {
  return Platform.OS === "web" ? `${config.apiBase}/api/mobile/gw?url=${encodeURIComponent(url)}` : url;
}

async function fetchPassport(model: MetaModel): Promise<PassportResult> {
  const id = resolveModelId(model);
  const low = `${model.baseUrl} ${id}`.toLowerCase();

  if (isAnthropic(model.baseUrl) || /anthropic\.com|\/v1\/messages/.test(low)) {
    // Снимок знает актуальные окна; синтетическая оценка не должна их затирать.
    const ctx = lookupSnapshot(model)?.ctx ?? anthropicCtx(id);
    const meta = sanitizeMeta({
      v: META_FORMAT_VERSION,
      ctx,
      reasoning: guessReasoning(id) ?? true,
      at: Date.now(),
      source: "passport",
    });
    return meta ? { meta } : { meta: null, error: "Anthropic: не удалось определить паспорт" };
  }

  if (isGemini(model.baseUrl) || /generativelanguage\.googleapis\.com|googleapis/.test(low)) {
    return googleMeta(model, id);
  }

  const base = normalizeChatUrl(model.baseUrl).replace(/\/chat\/completions.*$/, "");
  const url = maybeProxy(`${base}/models`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (model.apiKey) headers.Authorization = `Bearer ${model.apiKey}`;
    const resp = await fetch(url, { headers, signal: ctrl.signal });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { meta: null, error: `HTTP ${resp.status} /models: ${shortErrorText(body) || "(пустое тело)"}` };
    }
    let json: any;
    try {
      json = await resp.json();
    } catch {
      return { meta: null, error: "/models вернул не JSON" };
    }
    const meta = parseMeta(pickEntry(json, id)) ?? parseMeta(pickEntry(json, model.modelName));
    return meta ? { meta } : { meta: null, error: `/models: модель ${id} не найдена или лимиты не сообщены` };
  } catch (e: any) {
    return { meta: null, error: `/models: ${String(e?.message ?? e)}` };
  } finally {
    clearTimeout(timer);
  }
}

function pickEntry(json: any, id: string): any | null {
  const list: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
  return list.find((m) => m && (m.id === id || m.name === id)) ?? null;
}

/** Сетевой паспорт: один запрос на модель, с объединением уже известных полей. */
function refreshPassport(model: MetaModel, k: string): Promise<PassportResult> {
  const running = networkInflight.get(k);
  if (running) return running;
  const job = (async (): Promise<PassportResult> => {
    const result = await fetchPassport(model);
    if (!result.meta) return result;
    try {
      const snap = snapshotMeta(model);
      const hit = mem.get(k);
      let prev = snap;
      if (hit && isFreshMeta(hit)) prev = prev ? mergeMeta(prev, hit) : hit;
      const merged = mergeMeta(prev, result.meta) ?? result.meta;
      const saved = await saveMeta(k, merged);
      if (saved) {
        trace(
          "net",
          `паспорт ${resolveModelId(model)}: окно ${saved.ctx ?? "?"}, ответ ${saved.maxOut ?? "?"}, рассуждение ${
            saved.reasoning === true ? "да" : saved.reasoning === false ? "нет" : "?"
          }`,
        );
        return { meta: saved };
      }
      return { meta: null, error: "паспорт не прошёл проверку" };
    } finally {
      // finally внешнего IIFE ниже снимет inflight после удаления
    }
  })();
  const wrapped = job.finally(() => {
    networkInflight.delete(k);
  });
  networkInflight.set(k, wrapped);
  return wrapped;
}

// ── Проба окна ──────────────────────────────────────────────────────────────
// Один заведомо огромный запрос с max_tokens=1: провайдер обязан отказать и
// назвать максимум. Это НЕ лестница размеров (принятый большой запрос платный).
const PROBE_TOKENS = 10_000_001; // выше максимального окна из ТЗ (10M)
const PROBE_TIMEOUT_MS = 45_000;
let probeQueue: Promise<void> = Promise.resolve();

function serialProbe<T>(job: () => Promise<T>): Promise<T> {
  const next = probeQueue.then(job, job);
  probeQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function probeRequest(model: MetaModel): { url: string; headers: Record<string, string>; body: string } {
  const id = resolveModelId(model);
  const text = " a".repeat(PROBE_TOKENS);
  if (isAnthropic(model.baseUrl)) {
    return {
      url: maybeProxy(messagesUrl(model.baseUrl)),
      headers: { ...anthropicHeaders(model.apiKey ?? undefined), Accept: "application/json" },
      body: JSON.stringify({ model: id, max_tokens: 1, messages: [{ role: "user", content: text }] }),
    };
  }
  if (isGemini(model.baseUrl)) {
    const url = `${geminiBase(model.baseUrl)}/models/${encodeURIComponent(apiModelName(id))}:generateContent`;
    return {
      url: maybeProxy(url),
      headers: { ...geminiHeaders(model.apiKey ?? undefined), Accept: "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: { maxOutputTokens: 1 },
      }),
    };
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent":
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
  };
  if (model.apiKey) headers.Authorization = `Bearer ${model.apiKey}`;
  return {
    url: maybeProxy(normalizeChatUrl(model.baseUrl)),
    headers,
    body: JSON.stringify({ model: id, messages: [{ role: "user", content: text }], max_tokens: 1, stream: false }),
  };
}

type ProbeRun = { ctx?: number; error?: string; blocked?: boolean };

async function runProbeOnce(model: MetaModel): Promise<ProbeRun> {
  let req: { url: string; headers: Record<string, string>; body: string };
  try {
    req = probeRequest(model);
  } catch (e: any) {
    return { error: `не удалось собрать пробу: ${String(e?.message ?? e)}` };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const resp = await fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      signal: ctrl.signal,
    });
    const body = await resp.text().catch(() => "");
    if (resp.ok) {
      // Принятый огромный запрос платный — повторять/строить лестницу нельзя.
      return {
        error: `проба принята провайдером (HTTP ${resp.status}); большой запрос не повторяю`,
        blocked: true,
      };
    }
    const win = parseContextWindowFromError(body);
    if (win != null) return { ctx: win };
    return { error: `HTTP ${resp.status}: ${shortErrorText(body) || "(пустое тело)"}` };
  } catch (e: any) {
    const aborted = e?.name === "AbortError";
    return { error: aborted ? `таймаут ${Math.round(PROBE_TIMEOUT_MS / 1000)} с` : String(e?.message ?? e) };
  } finally {
    clearTimeout(timer);
  }
}

async function probeModel(model: MetaModel, k: string, base?: ModelMeta): Promise<ModelMeta> {
  const running = probeInflight.get(k);
  if (running) return running;
  const job = (async (): Promise<ModelMeta> => {
    const run = await serialProbe(() => runProbeOnce(model));
    const now = Date.now();
    if (run.ctx != null) {
      const meta = sanitizeMeta({
        v: META_FORMAT_VERSION,
        ctx: run.ctx,
        maxOut: base?.maxOut,
        reasoning: base?.reasoning,
        at: now,
        source: "probe",
      });
      if (meta) {
        const saved = await saveMeta(k, meta);
        trace("net", `проба окна ${providerLabel(model)} | ${resolveModelId(model)}: окно ${run.ctx}`);
        if (saved) return saved;
      }
    }
    if (run.blocked) {
      // Не храним ctx=32K как «паспорт»: запись без ctx не мешает позже
      // получить настоящий паспорт из сети, но навсегда запрещает повтор пробы.
      const blocked = sanitizeMeta({
        v: META_FORMAT_VERSION,
        at: now,
        source: "fallback",
        unknown: true,
        error: run.error,
        provider: providerLabel(model),
        probeBlocked: true,
        maxOut: base?.maxOut,
        reasoning: base?.reasoning,
      });
      if (blocked) {
        await saveMeta(k, blocked);
        trace(
          "net",
          `проба окна: ${providerLabel(model)} | ${resolveModelId(model)} принял большой запрос — повтор запрещён · ${
            run.error || ""
          }`,
        );
        return finalizeMeta(blocked);
      }
    }
    const failure = fallbackMeta(model, run.error || "окно не определено");
    const fallback = sanitizeMeta({
      ...failure,
      maxOut: base?.maxOut,
      reasoning: base?.reasoning,
      at: now,
    });
    const finalMeta = fallback ?? failure;
    await saveMeta(k, finalMeta);
    trace(
      "net",
      `проба окна не удалась: ${providerLabel(model)} | ${resolveModelId(model)} → 32K, контекст неизвестен · ${
        run.error || "окно не определено"
      }`,
    );
    return finalMeta;
  })();
  const wrapped = job.finally(() => {
    probeInflight.delete(k);
  });
  probeInflight.set(k, wrapped);
  return wrapped;
}

/** Достать паспорт: ручной → память → диск → снимок → сеть → проба. Никогда не бросает. */
export async function loadMeta(model: MetaModel, force = false): Promise<ModelMeta> {
  const k = metaKey(model);
  const manual = manualContextOf(model);
  await ensureSnapshotLoaded().catch(() => {});
  refreshSnapshotInBackground();

  let base: ModelMeta | undefined;
  const hit = mem.get(k);
  if (hit) {
    if (!isFreshMeta(hit)) {
      mem.delete(k);
      void AsyncStorage.removeItem(storeKey(k)).catch(() => {});
    } else if (!force) {
      if (hit.ctx !== undefined || manual != null) return finalizeMeta(hit, manual);
      base = hit; // частичная запись (например, только reasoning:false)
    } else {
      base = hit;
    }
  }
  if (!base && !force) {
    const saved = await readSaved(k);
    if (saved) {
      if (saved.ctx !== undefined || manual != null) {
        mem.set(k, saved);
        return finalizeMeta(saved, manual);
      }
      base = saved;
      mem.set(k, saved); // чтобы фоновый refresh учёл частичную запись
    }
  }

  // Ручное окно имеет приоритет над паспортом и пробой; остальные поля
  // (потолок ответа, рассуждение) можем добрать из снимка/сети в фоне.
  if (manual != null) {
    const snap = snapshotMeta(model);
    const merged = base && snap ? mergeMeta(snap, base) : base ?? snap;
    void refreshPassport(model, k);
    return finalizeMeta(merged ?? { v: META_FORMAT_VERSION, at: Date.now(), source: "manual" }, manual);
  }

  const snap = snapshotMeta(model);
  if (snap && !force) {
    // Офлайн работает сразу по снимку; свежий /models догоняет в фоне.
    const merged = base ? mergeMeta(snap, base) : snap;
    void refreshPassport(model, k);
    return finalizeMeta(merged ?? snap);
  }

  // Сети/паспорта нет — узнаём у провайдера. Если не вышло, пробуем окно.
  const net = await refreshPassport(model, k);
  if (net.meta) return finalizeMeta(net.meta);
  if (snap) {
    // force-режим: сеть не ответила, но снимок всё ещё валиден.
    const merged = base ? mergeMeta(snap, base) : snap;
    return finalizeMeta(merged ?? snap);
  }

  if (base?.probeBlocked) {
    trace(
      "net",
      `паспорт ${resolveModelId(model)} не получен (${providerLabel(model)}): ${shortErrorText(net.error || "нет данных")}; проба уже была принята провайдером — не повторяю`,
    );
    return finalizeMeta(base);
  }
  trace(
    "net",
    `паспорт ${resolveModelId(model)} не получен (${providerLabel(model)}): ${shortErrorText(net.error || "нет данных")}; пробую окно`,
  );
  const probed = await probeModel(model, k, base);
  return finalizeMeta(probed);
}
