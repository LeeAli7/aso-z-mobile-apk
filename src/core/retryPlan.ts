/**
 * Решение «что делать с отклонённым запросом» — чистая функция (I-16).
 *
 * Вынесено из цикла намеренно: раньше ветка «лимит токенов в минуту» делала
 * безусловный `continue`, и если история уже не ужималась (системный промпт +
 * схемы инструментов сами больше потолка), приложение молотило один и тот же
 * запрос бесконечно — за ночь выело дневную квоту Groq (3703 попытки).
 * Теперь у каждой ветки есть выход.
 */

import { CHARS_PER_TOKEN_RU } from "./contextMath";

export type RetryPlan =
  | { action: "retry-now"; shrinkTo?: number; waitMs?: number }
  | { action: "retry-wait"; waitMs: number }
  | { action: "fail"; error: string };

export function planRetry(o: {
  /** Номер попытки, с нуля. */
  attempt: number;
  kind: string;
  retryable: boolean;
  maxAttempts: number;
  /** Провайдер назвал потолок токенов в минуту. */
  limitTokens?: number;
  /** Сколько раз уже пытались лечить этот лимит в этом запросе. */
  tpmTries: number;
  /** Ужатие истории реально что-то уменьшило. */
  shrinkReduced: boolean;
  /** Пауза, посчитанная по типу ошибки. */
  waitMs?: number;
  /** Сырой текст ошибки — уходит как есть, если повторять нечего. */
  raw: string;
}): RetryPlan {
  // Абсолютный предохранитель: больше 12 запросов на один вызов не делаем.
  if (o.attempt >= 20) return { action: "fail", error: o.raw };

  if (o.limitTokens) {
    // Потолок токенов в минуту. Раньше здесь был немедленный повтор: он ждал
    // 0 мс, попадал в тот же заполненный минутный счётчик и падал — снаружи это
    // выглядело как «повтора не было вовсе» (Groq: «try again in 3.4s»).
    // Теперь: уменьшаем max_tokens, ждём столько, сколько назвал провайдер, и
    // повторяем до 3 раз. Сдаёмся только если ждать уже нечего (нет ни сжатия,
    // ни названного срока) — иначе так и молотили бы один и тот же запрос.
    const learnedNow = o.tpmTries === 0;
    const wait = Math.max(0, o.waitMs ?? 0);
    if (o.tpmTries >= 3) {
      return {
        action: "fail",
        error:
          `Модель не тянет запрос: системный промпт и инструменты вместе больше её лимита ` +
          `${o.limitTokens} токенов в минуту, и сжать историю уже нечем. ` +
          `Выбери модель с бо́льшим лимитом (TPM) — на этой задача не поедет.`,
      };
    }
    if (!learnedNow && !o.shrinkReduced && wait === 0) {
      return {
        action: "fail",
        error:
          `Модель не тянет запрос: системный промпт и инструменты вместе больше её лимита ` +
          `${o.limitTokens} токенов в минуту, и сжать историю уже нечем. ` +
          `Выбери модель с бо́льшим лимитом (TPM) — на этой задача не поедет.`,
      };
    }
    return { action: "retry-now", shrinkTo: o.limitTokens, waitMs: wait };
  }

  if (o.retryable && o.attempt < o.maxAttempts) {
    return { action: "retry-wait", waitMs: Math.max(0, o.waitMs ?? 0) };
  }

  return { action: "fail", error: o.raw };
}

/**
 * Сколько токенов просить под ответ, чтобы запрос целиком влез в потолок
 * провайдера (TPM = tokens per minute: вход + запрошенный ответ).
 *
 * Потолок ответа — это НЕ «сколько модель напишет», а «сколько ей разрешено».
 * Просить 8192 на модели с лимитом 8000 TPM бессмысленно: один такой запрос
 * больше всего лимита. Поэтому считаем бюджет от потолка и оставляем место
 * под инструменты, системный промпт и историю.
 */
export function planBudget(o: {
  /** Потолок провайдера в токенах в минуту (если известен). */
  tpm?: number;
  /** Схемы инструментов, токены. */
  toolsTokens: number;
  /** Системный промпт, токены. */
  sysTokens: number;
  /** История, символы (переводим в токены по курсу charsPerToken). */
  historyChars: number;
  /**
   * Сколько символов приходится на токен. Английский — 3.5–4, но русский
   * текст и JSON инструментов дают ~2.7, и провайдер считал запрос больше
   * потолка при нашей «влезающей» оценке → тот же 413 по кругу.
   * Курс подтягивается по факту (см. «Requested N» в ответе провайдера).
   */
  charsPerToken?: number;
}): { maxOut: number; historyBudget?: number } {
  // Потолок неизвестен: 8192. Меньший потолок обрезает аргументы write_file
  // на больших файлах (битый JSON → модель бросает инструмент и присылает код
  // в чат), а это хуже одного честного 413, после которого лимит уже известен.
  if (!o.tpm) return { maxOut: 8192 };

  const cpt = o.charsPerToken && o.charsPerToken > 1 ? o.charsPerToken : CHARS_PER_TOKEN_RU;
  const fixed = o.toolsTokens + o.sysTokens;
  const histTokens = Math.ceil(Math.max(0, o.historyChars) / cpt);
  // Ответ — не больше 40 % потолка и не больше 4096.
  const maxOut = Math.min(4096, Math.max(512, Math.floor(o.tpm * 0.4)));
  // ВХОД должен влезть сам по себе: если история съедает всё, провайдер отвечает
  // 413 «Request too large» независимо от max_tokens (реальный случай Groq:
  // вход 7383 при потолке 8000). Поэтому сначала освобождаем место под ответ,
  // и только потом — под историю.
  const inputCap = o.tpm - fixed - maxOut - 200;
  if (histTokens > inputCap) {
    return { maxOut, historyBudget: Math.max(300, inputCap) };
  }
  return { maxOut };
}
