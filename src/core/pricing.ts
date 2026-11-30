/**
 * pricing.ts — оценка стоимости запроса в долларах.
 *
 * Цифры токенов без денег ничего не говорят, поэтому держим прайс на 1M
 * токенов: отдельно промах кэша, попадание в кэш, запись кэша (у Anthropic
 * запись дороже обычного входа) и выход. Всё в USD.
 *
 * Прайс — снимок на 30.11.2026, off-peak где он есть (DeepSeek). Провайдер
 * может поменять тариф, поэтому на экране это подписано «оценка», а не счёт.
 */

export interface Price {
  /** вход, промах кэша */
  miss: number;
  /** вход, попадание в кэш */
  hit: number;
  /** запись кэша (Anthropic); 0 — провайдер не берёт */
  write: number;
  /** выход, включая токены рассуждений */
  out: number;
}

export interface PriceRule {
  /** по чему узнаём модель: подстрока в нижнем регистре */
  match: string;
  label: string;
  price: Price;
}

const RULES: PriceRule[] = [
  { match: "deepseek-v4-pro", label: "DeepSeek V4 Pro", price: { miss: 0.66, hit: 0.022, write: 0, out: 1.98 } },
  { match: "deepseek", label: "DeepSeek V4.1 Flash", price: { miss: 0.15, hit: 0.003, write: 0, out: 0.6 } },
  { match: "claude-haiku", label: "Claude Haiku 5.5", price: { miss: 0.1, hit: 0.01, write: 0.125, out: 0.5 } },
  { match: "claude-sonnet", label: "Claude Sonnet 5.5", price: { miss: 2, hit: 0.1, write: 2.5, out: 10 } },
  { match: "claude-opus", label: "Claude Opus 5.5", price: { miss: 5, hit: 0.5, write: 6.25, out: 25 } },
  { match: "gemini-3", label: "Gemini 3.x Flash", price: { miss: 0.75, hit: 0.075, write: 0, out: 3.75 } },
  { match: "gemini", label: "Gemini 2.5 Flash", price: { miss: 0.3, hit: 0.075, write: 0, out: 2.5 } },
];

/** Прайс для модели; null — тарифа нет, считаем только токены. */
export function priceFor(model: string): { label: string; price: Price } | null {
  const m = String(model || "").toLowerCase();
  for (const r of RULES) if (m.includes(r.match)) return { label: r.label, price: r.price };
  return null;
}

export interface CostInput {
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
}

/** Деньги за usage. Без тарифа — null. */
export function costOf(u: CostInput, model: string): number | null {
  const p = priceFor(model);
  if (!p) return null;
  const prompt = Math.max(0, u.promptTokens || 0);
  const cached = Math.min(prompt, Math.max(0, u.cachedTokens || 0));
  const written = Math.min(prompt - cached, Math.max(0, u.cacheWriteTokens || 0));
  const miss = Math.max(0, prompt - cached - written);
  const out = Math.max(0, u.completionTokens || 0);
  return (miss * p.price.miss + cached * p.price.hit + written * p.price.write + out * p.price.out) / 1_000_000;
}

/** Короткая запись денег: $0.0012 / $1.24 / <$0.0001 */
export function money(v: number | null): string {
  if (v === null || !isFinite(v)) return "—";
  if (v > 0 && v < 0.0001) return "<$0.0001";
  if (v < 1) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}
