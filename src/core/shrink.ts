/**
 * Ужатие истории под потолок токенов в минуту, который назвал провайдер.
 * Отдельный модуль без react-native — чтобы его можно было проверять тестами.
 */
import { sanitizeToolHistory } from "./history";
import { CHARS_PER_TOKEN_RU } from "./contextMath";

/**
 * После обрезки могли остаться tool-ответы без своего assistant (и наоборот).
 * Провайдер отвечает на такое 400, поэтому чиним пары вручную:
 * assistant остаётся только с теми вызовами, чьи результаты дошли.
 */
function repairPairs(ms: any[]): any[] {
  const out: any[] = [];
  let i = 0;
  while (i < ms.length) {
    const m = ms[i];
    if (m.role === "tool") {
      i++; // без предшественника — выбрасываем
      continue;
    }
    if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const results: any[] = [];
      let j = i + 1;
      while (j < ms.length && ms[j].role === "tool") {
        results.push(ms[j]);
        j++;
      }
      const ids = new Set(results.map((r) => r.tool_call_id));
      const keep = m.tool_calls.filter((c: any) => ids.has(c.id));
      if (!keep.length) {
        const txt = typeof m.content === "string" ? m.content : "";
        if (txt.trim()) out.push({ role: "assistant", content: txt });
      } else {
        out.push({ ...m, tool_calls: keep });
        for (const r of results) if (keep.some((c: any) => c.id === r.tool_call_id)) out.push(r);
      }
      i = j;
      continue;
    }
    out.push(m);
    i++;
  }
  return out;
}


/**
 * Ужать историю под названный потолок токенов.
 * Сначала сокращаем выводы инструментов, потом выбрасываем середину, но НАЧАЛО
 * (системный промпт и исходную просьбу) не трогаем — иначе модель теряет задачу
 * и отвечает так, будто чат только что начался.
 *
 * Гарантия: если вернулся не тот же массив, его размер ≤ target. На ступенях
 * лестницы 0.85/0.7/0.5/0.35 это важно: иначе повтор уходит с тем же телом и
 * приложение зацикливается на одном и том же отказе.
 */
export function shrinkMessages(messages: any[], maxTokens: number): any[] {
  const target = Math.max(1_000, Math.floor(maxTokens * CHARS_PER_TOKEN_RU));
  const contentLen = (m: any) => {
    const c = m?.content;
    if (typeof c === "string") return c.length;
    if (c == null) return 0;
    try { return JSON.stringify(c).length; } catch { return 1_500; }
  };
  const callsLen = (m: any) => {
    if (!Array.isArray(m?.tool_calls) || !m.tool_calls.length) return 0;
    try { return JSON.stringify(m.tool_calls).length; } catch { return 1_500; }
  };
  const size = (ms: any[]) => ms.reduce((s, m) => s + contentLen(m) + callsLen(m), 0);
  if (size(messages) <= target) return messages;

  // Крупные аргументы write_file/run_command тоже входят в тело запроса:
  // считаем их и заменяем на валидный короткий JSON, иначе 100-килобайтный
  // tool_call не давал сжатию ни одного байта и лестница упиралась в fail.
  const ms = messages.map((m) => {
    let out = m;
    if (m?.role === "tool" && typeof m.content === "string" && m.content.length > 900) {
      out = { ...out, content: out.content.slice(0, 900) + "\n…(сокращено из-за лимита контекста)" };
    }
    if (Array.isArray(out?.tool_calls) && out.tool_calls.length) {
      let changed = false;
      const calls = out.tool_calls.map((c: any) => {
        const args = c?.function?.arguments;
        if (typeof args === "string" && args.length > 900) {
          changed = true;
          return { ...c, function: { ...c.function, arguments: '{"truncated":true}' } };
        }
        return c;
      });
      if (changed) out = { ...out, tool_calls: calls };
    }
    return out;
  });
  if (size(ms) <= target) return repairPairs(sanitizeToolHistory(ms));

  const head = ms.slice(0, Math.min(4, ms.length));
  let tail = ms.slice(-10);
  while (tail.length > 1 && size([...head, ...tail]) > target) tail = tail.slice(1);
  let out = repairPairs(sanitizeToolHistory([...head, ...tail]));

  // Последний резерв: режем самые длинные строки (сначала не-system, потом
  // system), сохраняя роли и пары tool_call ↔ tool. Так цель достигается даже
  // на одном гигантском сообщении, а не «примерно».
  const minLen = (role: string) => (role === "system" ? 400 : 120);
  let guard = 0;
  while (size(out) > target && guard++ < 200) {
    let idx = -1;
    let longest = 0;
    for (let i = 0; i < out.length; i++) {
      const c = out[i]?.content;
      if (typeof c !== "string" || c.length <= minLen(String(out[i]?.role ?? ""))) continue;
      if (c.length > longest) { longest = c.length; idx = i; }
    }
    if (idx < 0) {
      // Строки уже на минимуме — убираем сами вызовы инструментов (пары
      // tool_call ↔ tool подчистит repairPairs ниже).
      const callIdx = out.findIndex((m) => Array.isArray(m.tool_calls) && m.tool_calls.length > 0);
      if (callIdx < 0) break;
      const noCalls = { ...out[callIdx] };
      delete noCalls.tool_calls;
      out[callIdx] = noCalls;
      continue;
    }
    const overflow = size(out) - target;
    const floor = minLen(String(out[idx].role ?? ""));
    const nextLen = Math.max(floor, longest - overflow - 16);
    if (nextLen >= longest) break;
    out[idx] = { ...out[idx], content: out[idx].content.slice(0, nextLen) + "…" };
  }

  // Если и это не помогло (например, гигантские system-блоки на минимуме) —
  // выбрасываем старейшие не-system сообщения, оставляя хотя бы один запрос.
  while (size(out) > target) {
    const drop = out.findIndex((m, i) => i > 0 && m.role !== "system");
    if (drop < 0) break;
    out.splice(drop, 1);
  }
  return repairPairs(sanitizeToolHistory(out));
}
