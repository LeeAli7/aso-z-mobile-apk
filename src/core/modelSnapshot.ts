/**
 * Встроенный снимок моделей: выжимка id / limit / reasoning для провайдеров
 * из PROVIDER_CATALOG. Статическая часть лежит в modelSnapshot.data.ts и
 * работает офлайн; раз в сутки в фоне обновляем её из публичного каталога
 * OpenCode (MIT) и складываем компактный результат в AsyncStorage.
 *
 * Схема повторяет идею OpenCode (bundled snapshot + background refresh +
 * offline fallback), но хранит только нужные нашему приложению поля.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import { config } from "./env";
import { trace } from "./trace";
import { MODEL_SNAPSHOT, MODEL_SNAPSHOT_AT, type SnapshotEntry } from "./modelSnapshot.data";
import { resolveModelId } from "./url";

export type SnapshotMap = Record<string, Record<string, SnapshotEntry>>;

export type SnapshotLookup = {
  ctx?: number;
  maxOut?: number;
  reasoning?: boolean;
  /** Когда снимок получен/собран (для выбора между статикой и кэшем). */
  at: number;
};

const KEY = "aso.modelSnapshot.v1";
const VERSION = 1;
const TTL = 24 * 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const API_URL = "https://models.opencode.ai/experimental/v2.0/api.json?type=chat";

/** Хост из baseUrl → провайдер в модели OpenCode. */
const PROVIDER_BY_HOST: Record<string, string> = {
  "api.openai.com": "openai",
  "api.anthropic.com": "anthropic",
  "generativelanguage.googleapis.com": "google",
  "openrouter.ai": "openrouter",
  "api.groq.com": "groq",
  "api.deepseek.com": "deepseek",
  "api.mistral.ai": "mistral",
  "api.x.ai": "xai",
  "api.together.xyz": "togetherai",
  "api.fireworks.ai": "fireworks-ai",
  "api.cerebras.ai": "cerebras",
  "api.deepinfra.com": "deepinfra",
  "api.moonshot.ai": "moonshotai",
  "dashscope-intl.aliyuncs.com": "alibaba",
  "open.bigmodel.cn": "zhipuai",
  "integrate.api.nvidia.com": "nvidia",
  "api.sambanova.ai": "sambanova",
  "api.perplexity.ai": "perplexity",
  "api.novita.ai": "novita-ai",
  "api.cohere.ai": "cohere",
};

const staticAt = (() => {
  const t = Date.parse(MODEL_SNAPSHOT_AT);
  return Number.isFinite(t) ? t : 0;
})();

let runtime: SnapshotMap | null = null;
let runtimeAt = 0;
let loaded = false;
let loadJob: Promise<void> | null = null;
let refreshJob: Promise<void> | null = null;
let lastAttempt = 0;

const hostOf = (baseUrl: string): string => {
  const m = /^https?:\/\/([^/:?#]+)/i.exec(String(baseUrl || "").trim());
  return m ? m[1].toLowerCase() : "";
};

function validNum(v: unknown, max: number): number | undefined {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const f = Math.floor(n);
  return f <= max ? f : undefined;
}

function sanitizeMap(raw: unknown): SnapshotMap | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: SnapshotMap = {};
  for (const host of Object.keys(PROVIDER_BY_HOST)) {
    const group = (raw as Record<string, unknown>)[host];
    if (!group || typeof group !== "object" || Array.isArray(group)) continue;
    const models: Record<string, SnapshotEntry> = {};
    for (const [id, val] of Object.entries(group as Record<string, unknown>)) {
      if (!id || !Array.isArray(val) || val.length < 3) continue;
      const ctx = validNum(val[0], 10_000_000) ?? 0;
      const maxOut = validNum(val[1], 10_000_000) ?? 0;
      const reasoning: 0 | 1 = val[2] ? 1 : 0;
      if (!ctx && !maxOut && !reasoning) continue;
      models[id] = [ctx, maxOut, reasoning];
    }
    if (Object.keys(models).length) out[host] = models;
  }
  return Object.keys(out).length ? out : null;
}

/** Компактный разбор ответа каталога OpenCode: только наши провайдеры и поля. */
export function parseCatalog(raw: unknown): SnapshotMap | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const api = raw as Record<string, any>;
  const selected: Record<string, any> = {};
  for (const host of Object.keys(PROVIDER_BY_HOST)) {
    const p = api[PROVIDER_BY_HOST[host]];
    if (!p || typeof p !== "object") continue;
    const models: SnapshotMap[string] = {};
    const list = p.models && typeof p.models === "object" ? p.models : {};
    for (const [id, model] of Object.entries<any>(list)) {
      if (!model || (model.type && model.type !== "chat")) continue;
      const ctx = validNum(model.limit?.context, 10_000_000) ?? 0;
      const maxOut = validNum(model.limit?.output, 10_000_000) ?? 0;
      const reasoning: 0 | 1 = model.capabilities?.reasoning?.supported ? 1 : 0;
      if (!ctx && !maxOut && !reasoning) continue;
      models[id] = [ctx, maxOut, reasoning];
    }
    if (Object.keys(models).length) selected[host] = models;
  }
  return sanitizeMap(selected);
}

export async function ensureSnapshotLoaded(): Promise<void> {
  if (loaded) return;
  if (loadJob) return loadJob;
  loadJob = (async () => {
    try {
      const raw = await AsyncStorage.getItem(KEY);
      if (raw) {
        let obj: any = null;
        try {
          obj = JSON.parse(raw);
        } catch {
          obj = null;
        }
        if (obj && obj.v === VERSION && Number.isFinite(obj.at)) {
          const data = sanitizeMap(obj.data);
          if (data) {
            runtime = data;
            runtimeAt = Number(obj.at);
          } else {
            await AsyncStorage.removeItem(KEY).catch(() => {});
          }
        } else {
          await AsyncStorage.removeItem(KEY).catch(() => {});
        }
      }
    } catch {
      // Битый/недоступный кэш не должен ломать офлайн-снимок.
    } finally {
      loaded = true;
      loadJob = null;
    }
  })();
  try {
    await loadJob;
  } catch {}
}

function mapFor(model: { baseUrl: string; modelName: string; apiModel?: string | null }): SnapshotMap | null {
  // Свежий кэш из сети важнее статики; старый не должен затирать более новый
  // встроенный снимок (при обновлении приложения).
  if (runtime && runtimeAt >= staticAt) return runtime;
  if (runtime && !Object.keys(MODEL_SNAPSHOT).length) return runtime;
  return MODEL_SNAPSHOT;
}

function findModel(models: Record<string, SnapshotEntry>, id: string): SnapshotEntry | undefined {
  if (Object.prototype.hasOwnProperty.call(models, id)) return models[id];
  const lower = id.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(models, lower)) return models[lower];
  const key = Object.keys(models).find((k) => k.toLowerCase() === lower);
  return key ? models[key] : undefined;
}

/** Синхронный поиск в снимке (после загрузки runtime-кэша, если он был). */
export function lookupSnapshot(model: {
  baseUrl: string;
  modelName: string;
  apiModel?: string | null;
}): SnapshotLookup | null {
  const host = hostOf(model.baseUrl);
  if (!host || !PROVIDER_BY_HOST[host]) return null;
  const map = mapFor(model);
  const models = map?.[host];
  if (!models) return null;
  const id = resolveModelId({ apiModel: model.apiModel ?? undefined, modelName: model.modelName });
  const entry = findModel(models, id) ?? findModel(models, String(model.modelName || ""));
  if (!entry) return null;
  const [ctx, maxOut, reasoning] = entry;
  const t = runtime && runtimeAt >= staticAt ? runtimeAt : staticAt;
  return {
    ctx: ctx > 0 ? ctx : undefined,
    maxOut: maxOut > 0 ? maxOut : undefined,
    reasoning: reasoning ? true : false,
    at: t || Date.now(),
  };
}

async function fetchCatalog(): Promise<void> {
  let url = API_URL;
  if (Platform.OS === "web") url = `${config.apiBase}/api/mobile/gw?url=${encodeURIComponent(url)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const resp = await fetch(url, { headers: { Accept: "application/json" }, signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = await resp.json();
    const data = parseCatalog(json);
    if (!data) throw new Error("пустой или несовместимый каталог");
    const at = Date.now();
    runtime = data;
    runtimeAt = at;
    try {
      await AsyncStorage.setItem(KEY, JSON.stringify({ v: VERSION, at, data }));
    } catch {}
    trace("net", `снимок моделей обновлён: ${Object.keys(data).length} провайдеров`);
  } catch (e: any) {
    trace("net", `снимок моделей не обновлён (работаю по встроенному): ${String(e?.message ?? e)}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Фоновое обновление снимка: не чаще раза в сутки; при ошибке повтор через 10 минут. */
export function refreshSnapshotInBackground(): void {
  if (refreshJob) return;
  void ensureSnapshotLoaded().then(() => {
    const now = Date.now();
    const stamp = runtime && runtimeAt >= staticAt ? runtimeAt : staticAt;
    if (now - stamp < TTL || now - lastAttempt < RETRY_MS) return;
    lastAttempt = now;
    refreshJob = fetchCatalog().finally(() => {
      refreshJob = null;
    });
  });
}

// Прогреваем runtime-кэш как можно раньше, не блокируя запуск.
void ensureSnapshotLoaded();
