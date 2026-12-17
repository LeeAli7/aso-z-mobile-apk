/**
 * compaction.ts — сжатие сессии в сводку (по образцу OpenCode `compaction.ts`).
 *
 * Зачем: у бесплатных провайдеров потолок в минуту (Groq gpt-oss — 8000 TPM),
 * а ход агента — это 3–4 запроса по 6–8 тыс. токенов. Обрезка середины истории
 * (shrink.ts) решала размер, но теряла смысл: модель забывала, что уже создала
 * файл, и начинала заново.
 *
 * Здесь вместо обрезки — отдельный запрос-сводка: сохраняем точные пути файлов,
 * команды, ошибки, незакрытые просьбы и состояние работы. Сводка ставится в
 * начало (её не выкидывает shrink, он держит голову) и хранится в AsyncStorage,
 * поэтому переживает и следующий ход, и перезапуск приложения.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { CHARS_PER_TOKEN_RU } from "./contextMath";

/** Правила: что обязано остаться в сводке. */
export const SUMMARY_RULES = `Ты сжимаешь рабочий журнал агента в сводку. Пиши по-русски, плотно, без вступлений.
Обязательно сохрани:
- точные пути файлов (полностью), что в них создано/изменено и сколько примерно символов;
- выполненные команды, которые что-то изменили (не весь вывод — только суть);
- тексты ошибок и что после них сделали;
- незакрытые просьбы пользователя и что осталось сделать;
- текущее состояние работы: что готово, что в процессе, на чём остановились.
Не выдумывай. Не пиши «пользователь попросил» без сути просьбы. Не сокращай имена файлов и команд.`;

/** Шаблон сводки: фиксированные разделы, чтобы модель не теряла структуру. */
export const SUMMARY_TEMPLATE = `Сводка:
1. Задача пользователя (дословно, если коротко).
2. Сделано (файлы с путями и размерами, команды, результаты).
3. Ошибки и как обошли.
4. Осталось сделать (по шагам).
5. Что нельзя потерять (важные значения, имена, ограничения).`;

const KEY = (sessionId: string) => `aso.compact.v1.${sessionId}`;

export type StoredSummary = {
  /** Текст сводки. */
  text: string;
  /** Когда сделана (мс). */
  at: number;
  /** Сколько сообщений было до сжатия — для лога и UI. */
  covered: number;
};

/** Грубая оценка токенов: русский текст и JSON дают ~2.7 символа на токен. */
export function estimateTokens(messages: any[], charsPerToken = CHARS_PER_TOKEN_RU): number {
  let chars = 0;
  for (const m of messages) {
    if (typeof m?.content === "string") chars += m.content.length;
    else if (Array.isArray(m?.content)) {
      for (const p of m.content) if (typeof p?.text === "string") chars += p.text.length;
    } else chars += 200;
    if (Array.isArray(m?.tool_calls)) chars += JSON.stringify(m.tool_calls).length;
  }
  return Math.ceil(chars / charsPerToken);
}

/** Сколько токенов остаётся под историю при данном окне и схемах инструментов. */
export function historyCapTokens(o: {
  window: number;
  tpm?: number;
  toolsTokens: number;
  maxOut: number;
}): number {
  // Для провайдера с TPM потолок запроса — именно TPM, а не окно модели.
  const cap = Math.min(o.window || 1_048_576, o.tpm || Number.MAX_SAFE_INTEGER);
  return Math.max(600, cap - o.toolsTokens - o.maxOut - 300);
}

/**
 * Порог, после которого пора сжимать: 90 % доступного места под историю.
 * Резерв под ответ и разметку уже вычтен в historyCapTokens.
 */
export function needsCompaction(historyTokens: number, cap: number): boolean {
  return cap > 0 && historyTokens > Math.round(cap * 0.9);
}

/**
 * Расшифровка истории для суммаризатора: без system, с обрезанными выводами.
 * Вывод инструмента режем с начала и конца (как OpenCode: 2000 символов),
 * потому что начало — команда, конец — результат.
 */
export function gradeTranscript(messages: any[], maxChars = 20_000): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (!m || m.role === "system") continue;
    if (m.role === "user") {
      const t = typeof m.content === "string" ? m.content : "";
      if (t.trim()) lines.push(`ПОЛЬЗОВАТЕЛЬ: ${clip(t, 3_000)}`);
      continue;
    }
    if (m.role === "assistant") {
      const t = typeof m.content === "string" ? m.content.trim() : "";
      if (t) lines.push(`АГЕНТ: ${clip(t, 2_500)}`);
      if (Array.isArray(m.tool_calls)) {
        for (const c of m.tool_calls) {
          const name = c?.function?.name ?? "?";
          const args = String(c?.function?.arguments ?? "");
          lines.push(`АГЕНТ → ${name}: ${clip(args, 600)}`);
        }
      }
      continue;
    }
    if (m.role === "tool") {
      const t = typeof m.content === "string" ? m.content : "";
      lines.push(`РЕЗУЛЬТАТ: ${clipMiddle(t, 2_000)}`);
    }
  }
  const out = lines.join("\n");
  return out.length > maxChars ? out.slice(out.length - maxChars) : out;
}

function clip(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n)}…`;
}

/** Обрезка с двух концов: начало — команда, конец — итог. */
function clipMiddle(s: string, n: number): string {
  if (s.length <= n) return s;
  const half = Math.floor((n - 40) / 2);
  return `${s.slice(0, half)}\n…(${s.length - half * 2} симв вырезано)…\n${s.slice(-half)}`;
}

/** Сводка для подстановки в начало запроса. */
export function summaryMessage(text: string): { role: "system"; content: string } {
  return {
    role: "system",
    content:
      `СВОДКА ПРЕДЫДУЩЕЙ РАБОТЫ (контекст сжат, чтобы влезть в лимит провайдера). ` +
      `Это факты из этого же чата — продолжай с этого места, не начинай заново:\n\n${text}`,
  };
}

export async function loadSummary(sessionId: string): Promise<StoredSummary | null> {
  if (!sessionId) return null;
  try {
    const raw = await AsyncStorage.getItem(KEY(sessionId));
    if (!raw) return null;
    const s = JSON.parse(raw) as StoredSummary;
    return s && typeof s.text === "string" && s.text.trim() ? s : null;
  } catch {
    return null;
  }
}

export async function saveSummary(sessionId: string, text: string, covered: number): Promise<void> {
  if (!sessionId || !text.trim()) return;
  try {
    await AsyncStorage.setItem(KEY(sessionId), JSON.stringify({ text, at: Date.now(), covered }));
  } catch {
    /* сводка не критична для ответа */
  }
}

export async function dropSummary(sessionId: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY(sessionId));
  } catch {}
}
