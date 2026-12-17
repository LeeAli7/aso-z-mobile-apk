/**
 * Чистый разбор окна контекста из текста ошибки провайдера.
 *
 * Пробе окна нужен только один запрос: заведомо огромный вход с max_tokens=1
 * заставляет провайдера отказать и назвать максимум. Здесь нет сети — только
 * извлечение числа, поэтому функция проверяется отдельно от React Native.
 */
export const PROBE_MIN_WINDOW = 2_048;
export const PROBE_MAX_WINDOW = 10_000_000;

const toInt = (raw: string): number | null => {
  const digits = raw.replace(/[\s,_]/g, "");
  if (!/^\d+$/.test(digits)) return null;
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n < PROBE_MIN_WINDOW || n > PROBE_MAX_WINDOW) return null;
  return n;
};

/**
 * Понимает формулировки OpenAI-совместимых, Anthropic, Gemini, vLLM, Ollama.
 * Возвращает только правдоподобное окно 2K–10M; иначе null, чтобы не принять
 * за окно размер нашего же запроса или max_tokens.
 */
export function parseContextWindowFromError(input: unknown): number | null {
  if (typeof input !== "string" || !input.trim()) return null;
  const text = input.replace(/\u00a0/g, " ").slice(0, 20_000);
  const patterns: RegExp[] = [
    /(?:maximum|max)\s+context\s+(?:length|window|size)\s*(?:is|of|=|:)?\s*([\d][\d\s,_]{2,})/i,
    /context\s+(?:length|window|size)\s*(?:is|of|=|:)?\s*([\d][\d\s,_]{2,})/i,
    /prompt\s+is\s+too\s+long[^0-9]*[\d][\d,_]*\s*tokens?\s*>\s*([\d][\d,_]+)/i,
    /exceeds?(?:\s+the)?\s+maximum(?:\s+number)?(?:\s+of)?(?:\s+tokens?)?(?:\s+allowed)?\s*\(?\s*([\d][\d,_]+)/i,
    /maximum(?:\s+number)?(?:\s+of)?\s+(?:input\s+)?tokens?(?:\s+allowed)?\s*\(?\s*([\d][\d,_]+)/i,
    /(?:maximum|max|limit)[^+]{0,80}[\d][\d,_]*\s*\+\s*[\d][\d,_]*\s*>\s*([\d][\d,_]+)/i,
    /(?:maximum|max|limit)[^0-9]{0,80}\(\s*[\d][\d,_]*\s*\+\s*[\d][\d,_]*\s*>\s*([\d][\d,_]+)\s*\)/i,
    /context\s+limit\s*(?:is|of|=|:)?\s*\(?\s*([\d][\d,_]+)/i,
    /\(\s*[\d][\d,_]*\s*\+\s*[\d][\d,_]*\s*>\s*([\d][\d,_]+)/i,
    /(?:maximum|max|limit|window|allowed)[^0-9]{0,50}\(\s*([\d][\d,_]+)\s*\)/i,
    /(?:maximum|context\s+limit|token\s+limit|max\s+context)[^0-9]{0,30}([\d][\d,_]{3,})/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const val = toInt(m[1]);
    if (val != null) return val;
  }
  return null;
}

/** Безопасная короткая выжимка тела ошибки для лога/паспорта (без ключей). */
export function shortErrorText(body: unknown, max = 360): string {
  const s = String(body ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
