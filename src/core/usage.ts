/**
 * usage.ts — учёт токенов (Hermes: display.show_cost / usage).
 *
 * Провайдеры при stream_options.include_usage присылают в SSE usage-блок;
 * gateway складывает его через recordUsage. UI (экран Использование)
 * читает getUsageSummary.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { costOf } from "./pricing";

export interface ProviderUsage {
  provider: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  cacheWriteTokens?: number;
  calls: number;
  /** Оценка в долларах по прайсу провайдера; null — тарифа нет. */
  cost?: number | null;
}

export interface ModelUsage {
  modelKey: string;
  provider: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Сколько входных токенов провайдер отдал из своего кэша (дешёвые). */
  cachedTokens: number;
  cacheWriteTokens?: number;
  calls: number;
  updatedAt: number;
}

export interface UsageRecord {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  cacheWriteTokens?: number;
}

const KEY = "aso_usage";

async function loadAll(): Promise<Record<string, ModelUsage>> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? (obj as Record<string, ModelUsage>) : {};
  } catch {
    return {};
  }
}

/**
 * Ключ записи: провайдер + модель. Раньше ключом была только модель, и два
 * разных провайдера с одинаковым именем модели складывались в одну строку —
 * по такой цифре нельзя понять, кому ты платишь.
 */
export function usageKey(provider: string, model: string): string {
  const p = String(provider || "").trim() || "—";
  const m = String(model || "").trim() || "—";
  return `${p}:${m}`;
}

/** Записать usage одного запроса. Никогда не бросает. */
export async function recordUsage(modelKey: string, provider: string, u: UsageRecord): Promise<void> {
  try {
    const all = await loadAll();
    const key = usageKey(provider, modelKey);
    const cur = all[key] ?? { modelKey, provider, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, calls: 0, updatedAt: 0 };
    cur.modelKey = modelKey;
    cur.provider = provider || cur.provider;
    if (typeof cur.cachedTokens !== "number") cur.cachedTokens = 0;
    cur.provider = provider || cur.provider;
    cur.promptTokens += Math.max(0, u.promptTokens | 0);
    cur.completionTokens += Math.max(0, u.completionTokens | 0);
    cur.totalTokens += Math.max(0, u.totalTokens | 0);
    cur.cachedTokens += Math.max(0, (u.cachedTokens ?? 0) | 0);
    cur.cacheWriteTokens = (cur.cacheWriteTokens || 0) + Math.max(0, (u.cacheWriteTokens ?? 0) | 0);
    cur.calls += 1;
    cur.updatedAt = Date.now();
    all[key] = cur;
    // держим до 100 моделей
    const keys = Object.keys(all);
    if (keys.length > 100) {
      keys
        .sort((a, b) => (all[a].updatedAt ?? 0) - (all[b].updatedAt ?? 0))
        .slice(0, keys.length - 100)
        .forEach((k) => delete all[k]);
    }
    await AsyncStorage.setItem(KEY, JSON.stringify(all));
  } catch {}
}

/** Сводка для UI: по моделям, по провайдерам и итог. */
export async function getUsageSummary(): Promise<{
  models: ModelUsage[];
  providers: ProviderUsage[];
  total: UsageRecord & { calls: number; cost: number };
}> {
  const all = await loadAll();
  const models = Object.values(all).sort((a, b) => b.totalTokens - a.totalTokens);

  const byProv = new Map<string, ProviderUsage>();
  for (const m of models) {
    const name = String(m.provider || "").trim() || "—";
    const cur = byProv.get(name) ?? { provider: name, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, calls: 0, cost: 0 };
    cur.promptTokens += m.promptTokens || 0;
    cur.completionTokens += m.completionTokens || 0;
    cur.totalTokens += m.totalTokens || 0;
    cur.cachedTokens += m.cachedTokens || 0;
    cur.cacheWriteTokens = (cur.cacheWriteTokens || 0) + (m.cacheWriteTokens || 0);
    cur.cost = (cur.cost || 0) + (costOf(m, m.modelKey) ?? 0);
    cur.calls += m.calls || 0;
    byProv.set(name, cur);
  }
  const providers = Array.from(byProv.values()).sort((a, b) => b.totalTokens - a.totalTokens);

  const total: UsageRecord & { calls: number; cost: number } = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    calls: 0,
    cost: 0,
  };
  for (const m of models) {
    total.promptTokens += m.promptTokens || 0;
    total.completionTokens += m.completionTokens || 0;
    total.totalTokens += m.totalTokens || 0;
    total.cachedTokens += m.cachedTokens || 0;
    total.cacheWriteTokens = (total.cacheWriteTokens || 0) + (m.cacheWriteTokens || 0);
    total.calls += m.calls || 0;
  }
  total.cost = providers.reduce((s, p) => s + (p.cost || 0), 0);
  return { models, providers, total };
}

export async function clearUsage(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {}
}

// ── Трата по чату (как в OpenCode: цена видна в окне модели) ────────────────
// Отдельный ключ, потому что старая сводка общая по моделям и не знает, к
// какому чату относится. Здесь — сумма на каждый sessionId.

export interface SessionCost {
  usd: number;
  promptTokens: number;
  completionTokens: number;
  calls: number;
  updatedAt: number;
}

const SKEY = "aso_session_cost";

async function loadSessions(): Promise<Record<string, SessionCost>> {
  try {
    const raw = await AsyncStorage.getItem(SKEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? (obj as Record<string, SessionCost>) : {};
  } catch {
    return {};
  }
}

/** Добавить цену шага к чату. Никогда не бросает. */
export async function recordSessionCost(
  sessionId: string,
  usd: number | null,
  u?: { promptTokens?: number; completionTokens?: number; cachedTokens?: number; cacheWriteTokens?: number; totalTokens?: number },
): Promise<void> {
  if (!sessionId) return;
  try {
    const all = await loadSessions();
    const cur = all[sessionId] ?? { usd: 0, promptTokens: 0, completionTokens: 0, calls: 0, updatedAt: 0 };
    if (usd && Number.isFinite(usd)) cur.usd += usd;
    cur.promptTokens += Math.max(0, u?.promptTokens ?? 0);
    cur.completionTokens += Math.max(0, u?.completionTokens ?? 0);
    cur.calls += 1;
    cur.updatedAt = Date.now();
    all[sessionId] = cur;
    // держим последние 60 чатов
    const keys = Object.keys(all);
    if (keys.length > 60) {
      keys
        .sort((a, b) => (all[a].updatedAt ?? 0) - (all[b].updatedAt ?? 0))
        .slice(0, keys.length - 60)
        .forEach((k) => delete all[k]);
    }
    await AsyncStorage.setItem(SKEY, JSON.stringify(all));
  } catch {}
}

/** Сколько потрачено в чате; null — ещё ничего. */
export async function readSessionCost(sessionId: string): Promise<SessionCost | null> {
  if (!sessionId) return null;
  const all = await loadSessions();
  return all[sessionId] ?? null;
}

/** Сумма по каждой модели (ключ как в usageKey) — для списка в окне выбора. */
export async function costByModel(): Promise<Record<string, number>> {
  const all = await loadAll();
  const out: Record<string, number> = {};
  for (const m of Object.values(all)) {
    const key = usageKey(m.provider, m.modelKey);
    out[key] = (out[key] ?? 0) + (costOf(m, m.modelKey) ?? 0);
  }
  return out;
}
