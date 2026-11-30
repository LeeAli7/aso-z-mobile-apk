/**
 * usageRead.ts — одни и те же токены у всех провайдеров, включая попадания в кэш.
 *
 * Зачем: стоимость запроса определяется не только размером, но и тем, попал ли
 * префикс в кэш провайдера. Кэш у всех свой:
 *   • OpenAI / DeepSeek — автоматический по префиксу, отдают
 *     `prompt_tokens_details.cached_tokens` (OpenAI) или
 *     `prompt_cache_hit_tokens` (DeepSeek);
 *   • Anthropic — только по `cache_control`, отдаёт `cache_read_input_tokens`
 *     и `cache_creation_input_tokens`;
 *   • Gemini — неявный кэш, отдаёт `cachedContentTokenCount`.
 *
 * Раньше мы читали только prompt/completion и потому не видели ни одного
 * попадания. Теперь видно, и в журнале, и на экране «Использование».
 */

export interface Tokens {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Сколько входных токенов пришло из кэша (дешёвая часть). */
  cachedTokens: number;
  /** Сколько входных токенов записано в кэш (Anthropic берёт за это дороже). */
  cacheWriteTokens: number;
}

const n = (v: unknown): number => {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? x : 0;
};

/** Привести usage любого провайдера к общему виду. null — если токенов нет. */
export function readUsage(u: any): Tokens | null {
  if (!u || typeof u !== "object") return null;

  const prompt =
    n(u.prompt_tokens) || n(u.input_tokens) || n(u.promptTokenCount) || 0;
  const completion =
    n(u.completion_tokens) || n(u.output_tokens) || n(u.candidatesTokenCount) || 0;

  // Кэш: три разных названия у трёх провайдеров.
  const cached =
    n(u.prompt_tokens_details?.cached_tokens) ||
    n(u.prompt_cache_hit_tokens) ||
    n(u.cache_read_input_tokens) ||
    n(u.cachedContentTokenCount) ||
    0;

  // Anthropic считает кэшированные токены ОТДЕЛЬНО от input_tokens:
  // полный вход = input + cache_read + cache_creation. Для цены и для
  // «сколько реально прочитала модель» нужен полный.
  const cacheWrite = n(u.cache_creation_input_tokens);
  const promptFull = prompt + n(u.cache_read_input_tokens) + cacheWrite;

  const total =
    n(u.total_tokens) || n(u.totalTokenCount) || promptFull + completion;

  if (!promptFull && !completion && !total) return null;
  return {
    promptTokens: promptFull,
    completionTokens: completion,
    totalTokens: total,
    cachedTokens: cached,
    cacheWriteTokens: cacheWrite,
  };
}

/** Однострочная запись в журнал: видно каждый шаг, долю кэша и деньги. */
export function usageLine(step: number, t: Tokens | null, label?: string, cost?: number | null): string {
  if (!t) return `[usage] шаг ${step}: провайдер не прислал usage`;
  const share = t.promptTokens > 0 ? Math.round((t.cachedTokens / t.promptTokens) * 100) : 0;
  const money = cost === null || cost === undefined ? "" : ` ≈ ${cost < 0.0001 ? "<$0.0001" : "$" + cost.toFixed(4)}`;
  return (
    `[usage] шаг ${step}${label ? ` (${label})` : ""}: ` +
    `вход ${t.promptTokens}, из кэша ${t.cachedTokens} (${share}%), выход ${t.completionTokens}${money}`
  );
}

/** Накопитель одного хода агента: по нему в журнале видно цену всей задачи. */
export const turn = { prompt: 0, completion: 0, cached: 0, write: 0, steps: 0, cost: 0 };

export function resetTurn(): void {
  turn.prompt = 0;
  turn.completion = 0;
  turn.cached = 0;
  turn.write = 0;
  turn.steps = 0;
  turn.cost = 0;
}

export function addTurn(t: Tokens | null | undefined, cost?: number | null): void {
  if (!t) return;
  turn.prompt += t.promptTokens || 0;
  turn.completion += t.completionTokens || 0;
  turn.cached += t.cachedTokens || 0;
  turn.write += t.cacheWriteTokens || 0;
  turn.steps += 1;
  if (cost) turn.cost += cost;
}

/** Итог хода одной строкой. */
export function turnLine(label?: string): string {
  const share = turn.prompt > 0 ? Math.round((turn.cached / turn.prompt) * 100) : 0;
  const money = turn.cost > 0 ? `, ≈ $${turn.cost.toFixed(4)}` : "";
  return (
    `[usage] ход${label ? ` (${label})` : ""}: ${turn.steps} шаг(ов), ` +
    `вход ${turn.prompt}, из кэша ${turn.cached} (${share}%), выход ${turn.completion}, ` +
    `всего ${turn.prompt + turn.completion}${money}`
  );
}
