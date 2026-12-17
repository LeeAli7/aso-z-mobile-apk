/**
 * Чистая арифметика бюджета контекста (без React Native) — чтобы её можно
 * было проверять обычным Node и не тащить в тесты AsyncStorage.
 *
 * Ориентиры: OpenCode v2.5.1 `session/compaction.ts` и `session/model-request.ts`
 * (MIT, см. THIRD_PARTY_NOTICES.md). Здесь только формулы, код не копировался.
 */

/** Русский текст плотнее английского: ~2.7 символа на токен, а не 3.5–4. */
export const CHARS_PER_TOKEN_RU = 2.7;

/** Резерв под ответ при сжатии: 15 % окна, но не меньше 16K (если окно ≥ 32K). */
export const COMPACT_RESERVE_SHARE = 0.15;
export const COMPACT_RESERVE_MIN = 16_000;

/** Сколько последних токенов истории оставлять дословно рядом со сводкой. */
export const COMPACT_KEEP_TOKENS = 15_000;

/** Запас к измеренному провайдером входу: оценка могла недосчитать. */
export const MEASURED_CUSHION = 0.15;

/** Лестница ужатия после отказа «слишком длинно»: доли первого отклонённого входа. */
export const SHRINK_STEPS = [0.85, 0.7, 0.5, 0.35] as const;

/**
 * Наибольший вход, который ещё оставляет окну место под ответ.
 * Окно 32K и больше — резерв max(15 %, 16K); меньше 32K — только 15 %.
 * Неизвестное окно (0) — без автосжатия (Infinity).
 */
export function contextCeiling(window: number): number {
  if (!Number.isFinite(window) || window <= 0) return Number.POSITIVE_INFINITY;
  const share = Math.floor(window * COMPACT_RESERVE_SHARE);
  const reserve = window >= 2 * COMPACT_RESERVE_MIN ? COMPACT_RESERVE_MIN : 0;
  return window - Math.max(share, reserve);
}

/** Измеренный вход (последний ответ провайдера) + новые сообщения + запас 15 %. */
export function measuredPrompt(measured: number, newTokens = 0): number {
  if (!Number.isFinite(measured) || measured <= 0) return 0;
  return Math.ceil((measured + Math.max(0, newTokens)) * (1 + MEASURED_CUSHION));
}

/** Цель ужатия на шаге лестницы; 0 — шаги кончились. */
export function shrinkTarget(firstRejectedTokens: number, step: number): number {
  const share = SHRINK_STEPS[step];
  if (!share || !Number.isFinite(firstRejectedTokens) || firstRejectedTokens <= 0) return 0;
  return Math.max(256, Math.floor(firstRejectedTokens * share));
}

/** Грубая оценка токенов по символам текста (русский курс по умолчанию). */
export function tokensFromChars(chars: number, charsPerToken = CHARS_PER_TOKEN_RU): number {
  const cpt = Number.isFinite(charsPerToken) && charsPerToken > 1 ? charsPerToken : CHARS_PER_TOKEN_RU;
  return Math.ceil(Math.max(0, chars) / cpt);
}
