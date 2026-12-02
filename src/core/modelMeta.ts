/**
 * Паспорт модели от провайдера (/models).
 *
 * Зачем: окно контекста и поддержку рассуждения нельзя держать константами —
 * у 120B на Groq это 131K и reasoning_effort, у локальной 7B — 8K и ничего.
 * Справочник отдаёт разные поля, поэтому разбираем известные варианты и
 * запоминаем результат на 6 часов (и в памяти, и в AsyncStorage, чтобы
 * настройки показывали реальный максимум сразу после перезапуска).
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import { config } from "./env";
import { trace } from "./trace";
import { normalizeChatUrl } from "./url";

export type ModelMeta = {
  /** Настоящее окно контекста, токенов. */
  ctx?: number;
  /** Потолок ответа, токенов. */
  maxOut?: number;
  /** Провайдер умеет рассуждение (reasoning_effort / thinking). */
  reasoning?: boolean;
  /** Когда проверяли (мс). */
  at: number;
};

type Probe = {
  modelName: string;
  baseUrl: string;
  apiKey?: string | null;
  apiModel?: string | null;
};

const TTL = 6 * 60 * 60 * 1000;
const mem = new Map<string, ModelMeta>();
const inflight = new Map<string, Promise<ModelMeta | null>>();

export const metaKey = (m: { baseUrl: string; modelName: string }) => `${m.baseUrl}|${m.modelName}`;
const storeKey = (k: string) => `aso.meta.v1.${k}`;

const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
};

function pickEntry(json: any, id: string): any | null {
  const list: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
  return list.find((m) => m && (m.id === id || m.name === id)) ?? null;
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
  if (!hit) return null;
  const ctx =
    num(hit.context_window) ??
    num(hit.context_length) ??
    num(hit.max_context_length) ??
    num(hit.max_input_tokens) ??
    num(hit.max_model_len) ??
    num(hit.top_provider?.context_length);
  const maxOut =
    num(hit.max_completion_tokens) ??
    num(hit.max_output_tokens) ??
    num(hit.top_provider?.max_completion_tokens);
  let reasoning: boolean | undefined;
  const params = hit.supported_parameters ?? hit.capabilities?.supported_parameters;
  if (Array.isArray(params)) reasoning = params.some((p: unknown) => /reason|thinking/i.test(String(p)));
  else if (typeof hit.capabilities?.reasoning === "boolean") reasoning = hit.capabilities.reasoning;
  else if (typeof hit.reasoning === "boolean") reasoning = hit.reasoning;
  // Провайдер молчит — смотрим на семейство модели.
  if (reasoning === undefined) reasoning = guessReasoning(String(hit.id ?? hit.name ?? ""));
  if (!ctx && !maxOut && reasoning === undefined) return null;
  return { ctx, maxOut, reasoning, at: Date.now() };
}

/** Уже известный паспорт (без сети) — для синхронных мест вроде бюджета. */
export function peekMeta(model: { baseUrl: string; modelName: string }): ModelMeta | null {
  return mem.get(metaKey(model)) ?? null;
}

/** Провайдер отверг reasoning_effort — больше не шлём и говорим об этом в UI. */
export function markNoReasoning(model: { baseUrl: string; modelName: string }): void {
  const k = metaKey(model);
  const prev = mem.get(k);
  const next: ModelMeta = { ...(prev ?? { at: Date.now() }), reasoning: false, at: Date.now() };
  mem.set(k, next);
  void AsyncStorage.setItem(storeKey(k), JSON.stringify(next)).catch(() => {});
}

/** Окно Claude по семейству: Anthropic лимиты в /v1/models не отдаёт. */
function anthropicCtx(id: string): number {
  const m = String(id || "").toLowerCase();
  if (/claude-(sonnet|opus)-4|claude-[a-z-]*4[.-]/.test(m)) return 200000; // 1M только по beta-заголовку
  return 200000;
}

/** Список моделей Google: /v1beta/models с ключом в query. */
async function googleMeta(model: Probe, id: string): Promise<ModelMeta | null> {
  try {
    const raw = String(model.baseUrl || "");
    const origin = (raw.match(/^https?:\/\/[^/]+/) ?? ["https://generativelanguage.googleapis.com"])[0];
    const ver = /\/(v1beta|v1alpha|v1)(\/|$)/.exec(raw)?.[1] ?? "v1beta";
    const key = model.apiKey ?? "";
    const url = `${origin}/${ver}/models?key=${encodeURIComponent(key)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const resp = await fetch(url, {
      headers: { Accept: "application/json", ...(key ? { "x-goog-api-key": key } : {}) },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json: any = await resp.json();
    const list: any[] = Array.isArray(json?.models) ? json.models : [];
    const hit = list.find((m) => String(m?.name ?? "").replace(/^models\//, "") === id) ??
      list.find((m) => String(m?.name ?? "").endsWith(`/${id}`));
    if (!hit) return null;
    return {
      ctx: num(hit.inputTokenLimit),
      maxOut: num(hit.outputTokenLimit),
      reasoning: !!num(hit.thinking) || /gemini-(2\.[5-9]|3)/i.test(id) || undefined,
      at: Date.now(),
    };
  } catch {
    return null;
  }
}

/** Достать паспорт: память → диск → сеть. Никогда не бросает. */
export async function loadMeta(model: Probe, force = false): Promise<ModelMeta | null> {
  const k = metaKey(model);
  const hit = mem.get(k);
  if (hit && !force && Date.now() - hit.at < TTL) return hit;

  if (!force) {
    try {
      const raw = await AsyncStorage.getItem(storeKey(k));
      if (raw) {
        const saved = JSON.parse(raw) as ModelMeta;
        if (saved && Date.now() - saved.at < TTL) {
          mem.set(k, saved);
          return saved;
        }
      }
    } catch {}
  }

  const running = inflight.get(k);
  if (running) return running;

  const job = (async (): Promise<ModelMeta | null> => {
    try {
      const id = model.apiModel ?? model.modelName;
      const low = `${model.baseUrl} ${id}`.toLowerCase();

      // Google: свой список /v1beta/models, другие имена полей и ключ в query.
      if (/generativelanguage\.googleapis\.com|googleapis/.test(low)) {
        const meta = await googleMeta(model, id);
        if (meta) {
          mem.set(k, meta);
          void AsyncStorage.setItem(storeKey(k), JSON.stringify(meta)).catch(() => {});
          trace("net", `паспорт ${id}: окно ${meta.ctx ?? "?"}, ответ ${meta.maxOut ?? "?"}, рассуждение ${meta.reasoning ? "да" : "?"} (Google)`);
          return meta;
        }
        return null;
      }

      // Anthropic окно не публикует (/v1/models без лимитов) — берём по семейству.
      if (/anthropic\.com|\/v1\/messages/.test(low)) {
        const meta: ModelMeta = { ctx: anthropicCtx(id), reasoning: guessReasoning(id) ?? true, at: Date.now() };
        mem.set(k, meta);
        void AsyncStorage.setItem(storeKey(k), JSON.stringify(meta)).catch(() => {});
        trace("net", `паспорт ${id}: окно ${meta.ctx} по семейству, рассуждение да (Anthropic)`);
        return meta;
      }

      const base = normalizeChatUrl(model.baseUrl).replace(/\/chat\/completions.*$/, "");
      let url = `${base}/models`;
      if (Platform.OS === "web") url = `${config.apiBase}/api/mobile/gw?url=${encodeURIComponent(url)}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const headers: Record<string, string> = { Accept: "application/json" };
      if (model.apiKey) headers.Authorization = `Bearer ${model.apiKey}`;
      const resp = await fetch(url, { headers, signal: ctrl.signal });
      clearTimeout(timer);
      if (!resp.ok) return null;
      const json: any = await resp.json();
      const meta = parseMeta(pickEntry(json, id)) ?? parseMeta(pickEntry(json, model.modelName));
      if (!meta) {
        trace("net", `паспорт ${id}: провайдер не сообщил окно и рассуждение`);
        return null;
      }
      trace(
        "net",
        `паспорт ${id}: окно ${meta.ctx ?? "?"}, ответ ${meta.maxOut ?? "?"}, рассуждение ${meta.reasoning === true ? "да" : meta.reasoning === false ? "нет" : "?"}`,
      );
      mem.set(k, meta);
      void AsyncStorage.setItem(storeKey(k), JSON.stringify(meta)).catch(() => {});
      return meta;
    } catch {
      return null;
    } finally {
      inflight.delete(k);
    }
  })();
  inflight.set(k, job);
  return job;
}
