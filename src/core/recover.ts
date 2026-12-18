/**
 * recover.ts — что делать с ходом, который не дожил до ответа.
 *
 * Ход может умереть не по вине сети: Android убивает процесс в фоне, JS
 * перезагружается (Metro/Hot Reload), пользователь смахивает приложение. Для
 * человека это выглядит одинаково — «я написал, а ответа нет, и никакой
 * ошибки тоже нет». Поэтому на старте мы находим такие сообщения сами и
 * ставим им `failed`: тогда в чате появляется кнопка «Повторить», и ход можно
 * продолжить с того же места.
 *
 * Признаки оборванного хода:
 *  · `streaming` — ответ начал приходить и оборвался на середине;
 *  · `pending` у сообщения пользователя — отправили, ответа не дождались
 *    (умерли до первого токена; раньше этот случай вообще не ловился).
 */

export interface StoredMsg {
  role?: string;
  content?: unknown;
  streaming?: boolean;
  pending?: boolean;
  failed?: boolean;
  /** Ход оборван не сетью, а смертью процесса — такой можно продолжить сам. */
  interrupted?: boolean;
}

/** Свежий оборванный ход продолжаем сами; старый — оставляем как есть. */
export const INTERRUPT_RESUME_MS = 30 * 60_000;

/** Есть ли в переписке след оборванного хода. */
export function isInterrupted(messages: StoredMsg[]): boolean {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  if (messages.some((m) => m && m.streaming)) return true;
  return messages.some((m) => m && m.pending && m.role === "user");
}

/**
 * Снимает «в полёте» и помечает последнее сообщение пользователя как
 * неудачное, чтобы UI показал «Повторить». Мутирует массив (это данные,
 * только что прочитанные из хранилища) и возвращает true, если что-то нашли.
 */
export function markInterrupted<T extends StoredMsg>(messages: T[]): boolean {
  if (!isInterrupted(messages)) {
    // даже если ход целый — застрявший streaming не должен блокировать ввод
    for (const m of messages) if (m && m.streaming) m.streaming = false;
    return false;
  }
  let recovered = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === "user") {
      if (!m.failed) m.failed = true;
      m.pending = false;
      // Смерть процесса — не ошибка провайдера: такой ход продолжаем сами.
      m.interrupted = true;
      recovered = true;
      break;
    }
  }
  for (const m of messages) {
    if (m && m.streaming) m.streaming = false;
    if (m && m.pending) m.pending = false;
  }
  return recovered;
}

/**
 * Загрузка сессий на старте. Свежий оборванный ход помечаем как interrupted
 * (ChatScreen сам его продолжит). Старые сессии не чиним и не показываем как
 * ошибку: снимаем «в полёте» и failed/interrupted у неотвеченного хвоста,
 * чтобы при открытии не было ни ложной ошибки, ни кнопки «Повторить».
 */
export function recoverOnLoad<T extends StoredMsg>(
  messages: T[],
  updatedAt: number,
  now = Date.now(),
): boolean {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  if (now - (updatedAt || 0) <= INTERRUPT_RESUME_MS) {
    return markInterrupted(messages);
  }
  for (const m of messages) {
    if (!m) continue;
    if (m.streaming) m.streaming = false;
    if (m.pending) m.pending = false;
  }
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") { lastUser = i; break; }
  }
  if (lastUser < 0) return false;
  const answered = messages.slice(lastUser + 1).some((m) => {
    if (m?.role !== "assistant") return false;
    const c = m.content;
    return typeof c === "string" && c.trim().length > 0;
  });
  if (answered) return false;
  const tail = messages[lastUser];
  let changed = false;
  if (tail.failed) { delete tail.failed; changed = true; }
  if (tail.interrupted) { delete tail.interrupted; changed = true; }
  return changed;
}
