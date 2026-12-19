/**
 * Чистая логика автодокрутки агента и фильтрации служебных подсказок.
 * Вынесено из gateway.ts, чтобы сценарий «поищи новости» при сломанном
 * поиске проверялся тестом без сети и React Native.
 */

/**
 * Служебные подсказки, которые gateway добавляет модели сам. Их нельзя
 * сохранять как пользовательские сообщения и отдавать в UI.
 *
 * Отличаем только наши шаблоны, а не любой текст пользователя с «[System:».
 */
const AUTO_PROMPT_RE =
  /^\[System: (?:Продолжи задачу|Дай итоговый ответ|В todo остались|ответ пустой|Не выводи код|Ты вывел|Ты третий раз|Your previous response|The previous response|ответь на вопрос)/i;

export function isAutoPromptMessage(m: any): boolean {
  return m?.role === "user" && typeof m?.content === "string" && AUTO_PROMPT_RE.test(m.content);
}

/** История для UI/сохранения — без служебных принудительных подсказок. */
export function stripAutoPrompts<T = any>(messages: T[]): T[] {
  return (messages ?? []).filter((m) => !isAutoPromptMessage(m));
}

/**
 * Инструмент вернул ошибку текстом (web_search и др. возвращают строку, а не
 * throw). executeTool при этом отдаёт ok:true — поэтому смотрим на начало
 * результата, а не только на флаг.
 */
export function toolResultIndicatesError(r: { ok: boolean; broken?: boolean; result?: string }): boolean {
  if (!r.ok || r.broken) return true;
  return /^(?:поиск не удался|ошибк[аи](?:\s|:)|error\b|tool .* does not exist|вызов не выполнен|команда не выполнена|команда остановлена по тайм-ауту|команда заблокирована|не удалось запустить в фоне|инструмент .* недоступен|рантайм доступен только)/i.test(
    String(r.result ?? "").trim(),
  );
}

export type ContinuationReason = "empty_after_tools" | "open_todos" | "empty_no_tools";

export interface ContinuationInput {
  /** Текст ответа модели на текущем шаге. */
  text: string;
  /** Исполненные не-служебные инструменты за ход. */
  toolsUsedInTurn: number;
  /** Любые исполненные инструменты, включая служебные. */
  toolCallsInTurn: number;
  /** Хоть один шаг инструментов за ход вернул ошибку (не только последний). */
  toolErrorInTurn: boolean;
  /** Докрутка уже была в этом ходе. */
  autoContinueUsed: boolean;
  /** В todo остались pending/in_progress, изменённые в этом ходе. */
  openTodos: boolean;
  /** false — автодокрутка выключена (например, фоновая автозадача). */
  autoContinueAllowed?: boolean;
}

export interface ContinuationDecision {
  continue: boolean;
  reason?: ContinuationReason;
  /** Текст служебной подсказки, которую видит только модель. */
  prompt?: string;
  /** Нужно ли положить короткий ответ ассистента перед подсказкой. */
  includeAssistant?: boolean;
}

export const PROMPT_FINAL_AFTER_TOOLS =
  "[System: Дай итоговый ответ по задаче одной короткой строкой. Не повторяй промежуточные рассуждения.]";
export const PROMPT_OPEN_TODOS =
  "[System: В todo остались открытые задачи. Продолжи их выполнение; если всё готово — отметь задачи выполненными и дай итоговый ответ.]";
export const PROMPT_EMPTY_NO_TOOLS =
  "[System: ответ пустой — ответь на вопрос пользователя.]";

/**
 * Решение после ответа модели без вызова инструментов.
 *
 * Докрутка только по явному признаку незавершённости:
 *  - после инструмента нет итогового ответа (пустой текст);
 *  - открытые todo, и инструмент не вернул ошибку, о которой агент уже сообщил;
 *  - пустой ответ без единого инструмента (служебные тулы не считаются прогрессом).
 * Максимум одна докрутка за ход. Короткий текст, включая сообщение об ошибке
 * поиска, сам по себе не причина.
 */
export function decideContinuation(input: ContinuationInput): ContinuationDecision {
  const short = (input.text || "").trim();
  if (input.autoContinueAllowed === false) return { continue: false };
  if (input.autoContinueUsed) return { continue: false };

  if (input.toolsUsedInTurn > 0 && short.length === 0) {
    return { continue: true, reason: "empty_after_tools", prompt: PROMPT_FINAL_AFTER_TOOLS };
  }
  if (
    input.toolsUsedInTurn > 0 &&
    short.length > 0 &&
    !input.toolErrorInTurn &&
    input.openTodos
  ) {
    return {
      continue: true,
      reason: "open_todos",
      prompt: PROMPT_OPEN_TODOS,
      includeAssistant: true,
    };
  }
  if (short.length === 0 && input.toolCallsInTurn === 0) {
    return { continue: true, reason: "empty_no_tools", prompt: PROMPT_EMPTY_NO_TOOLS };
  }
  return { continue: false };
}
