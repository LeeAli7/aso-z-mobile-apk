/**
 * trace.ts — один журнал на всё приложение.
 *
 * Задача: когда что-то ломается или тормозит, причина должна быть видна в
 * Metro-консоли без расспросов. Поэтому каждый шаг агента, каждый вызов
 * инструмента, каждый запрос и каждое подозрительное место в интерфейсе
 * пишут сюда одну строку с меткой времени.
 *
 * Формат: `ASO 12.345 [net] …` — секунды от старта, категория, сообщение.
 * Категории: ui, net, stream, tool, turn, app, perf, err.
 * Хвост последних 800 строк можно забрать целиком через dumpTrace().
 */

export type Cat = "ui" | "net" | "stream" | "tool" | "turn" | "app" | "perf" | "err";

const START = Date.now();
const MAX = 800;
const buf: string[] = [];

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function stamp(): string {
  const ms = Date.now() - START;
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${pad(m)}:${pad(s % 60)}.${pad(ms % 1000, 3)}`;
}

/** Одна строка журнала. `data` печатается следом, если есть. */
export function trace(cat: Cat, msg: string, data?: unknown): void {
  const line = `${stamp()} [${cat}] ${msg}`;
  buf.push(line);
  if (buf.length > MAX) buf.splice(0, buf.length - MAX);
  // eslint-disable-next-line no-console
  console.log(`ASO ${line}`);
  if (data !== undefined) {
    let s: string;
    try {
      s = typeof data === "string" ? data : JSON.stringify(data);
    } catch {
      s = String(data);
    }
    if (s && s !== "{}") {
      const cut = s.length > 1200 ? `${s.slice(0, 1200)}…(+${s.length - 1200})` : s;
      buf.push(`      ${cut}`);
      if (buf.length > MAX) buf.splice(0, buf.length - MAX);
      // eslint-disable-next-line no-console
      console.log(`ASO      ${cut}`);
    }
  }
}

/** Ошибка с контекстом: где случилось и что было до неё. */
export function traceErr(where: string, e: unknown, extra?: unknown): void {
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  const stack = e instanceof Error && e.stack ? e.stack.split("\n").slice(1, 4).join(" | ") : "";
  trace("err", `${where}: ${msg}${stack ? ` — ${stack}` : ""}`, extra);
}

/** Таймер: вернёт функцию, которая запишет «сколько заняло». */
export function traceTimer(cat: Cat, label: string, extra?: unknown): (note?: string) => void {
  const t0 = Date.now();
  return (note?: string) => {
    trace(cat, `${label}: ${Date.now() - t0} мс${note ? ` — ${note}` : ""}`, extra);
  };
}

/** Весь хвост журнала одной строкой (для «скопировать» / отправки). */
export function dumpTrace(): string {
  return buf.join("\n");
}

/** Размер и состав тела запроса — чтобы видеть, что именно улетает. */
export function bodyStats(body: any): Record<string, unknown> {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  let chars = 0;
  for (const m of msgs) {
    const c = m?.content;
    if (typeof c === "string") chars += c.length;
    else if (Array.isArray(c)) for (const p of c) if (typeof p?.text === "string") chars += p.text.length;
  }
  const tools = Array.isArray(body?.tools) ? body.tools.length : 0;
  let toolsChars = 0;
  try {
    toolsChars = JSON.stringify(body?.tools ?? []).length;
  } catch {}
  return {
    сообщений: msgs.length,
    история_симв: chars,
    инструментов: tools,
    схемы_инструментов_симв: toolsChars,
    max_tokens: body?.max_tokens,
    stream: body?.stream,
  };
}
