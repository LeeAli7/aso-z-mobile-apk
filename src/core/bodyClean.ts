/**
 * bodyClean.ts — починка тела запроса после 400 INVALID_ARGUMENT.
 *
 * Gemini (и часть OpenAI-совместимых шлюзов) отвечают «Request contains an
 * invalid argument» без указания места. Практика показывает три причины,
 * которые мы можем убрать сами, не теряя смысла диалога:
 *   1) сообщение с пустым content (бывает после вложений и обрезанной истории);
 *   2) tool-сообщение без пары — assistant с tool_calls, которого уже нет;
 *   3) tool_calls без результата (история обрезана посередине).
 * Пустые части Gemini не принимает вовсе, а сиротские вызовы — «invalid
 * argument» в чистом виде.
 */

type Msg = Record<string, any>;

const isEmpty = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "");

export function cleanMessagesForProvider(input: Msg[]): Msg[] {
  if (!Array.isArray(input)) return input;

  // 1) пустые content
  let out: Msg[] = input.map((m) => {
    if (!m || typeof m !== "object") return m;
    const hasCalls = Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
    const isParts = Array.isArray(m.content);
    // пустой результат инструмента — не «пустое сообщение», а валидный ответ
    if (m.role === "tool" && isEmpty(m.content)) return { ...m, content: "(пусто)" };
    if (isEmpty(m.content) && !hasCalls && !isParts) {
      // системную/пользовательскую пустоту выкидываем, assistant без вызовов тоже
      return { ...m, __drop: true };
    }
    return m;
  }).filter((m) => !m?.__drop);
  out = out.map(({ __drop, ...rest }: any) => rest);

  // 2) сиротские tool-сообщения (нет вызова с таким id выше)
  const seen = new Set<string>();
  const kept: Msg[] = [];
  for (const m of out) {
    if (m?.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) if (c?.id) seen.add(String(c.id));
    }
    if (m?.role === "tool") {
      const id = String(m.tool_call_id ?? "");
      if (!id || !seen.has(id)) continue; // результата без вызова не бывает
    }
    kept.push(m);
  }

  // 3) вызовы без результата (модель будет ждать ответ, которого нет)
  const answered = new Set<string>();
  for (const m of kept) if (m?.role === "tool" && m.tool_call_id) answered.add(String(m.tool_call_id));
  const fixed: Msg[] = [];
  for (const m of kept) {
    if (m?.role === "assistant" && Array.isArray(m.tool_calls)) {
      const calls = m.tool_calls.filter((c: any) => c?.id && answered.has(String(c.id)));
      if (calls.length === 0) {
        // вызовов не осталось — сообщение без них бессмысленно, но текст оставляем
        const { tool_calls, ...rest } = m;
        if (isEmpty(rest.content)) continue;
        fixed.push(rest);
        continue;
      }
      fixed.push({ ...m, tool_calls: calls });
      continue;
    }
    fixed.push(m);
  }
  return fixed;
}

/** Компактное описание сообщений для лога: роли, длины, пустые части. */
export function describeMessages(msgs: Msg[]): string {
  return (msgs ?? [])
    .map((m, i) => {
      const c = m?.content;
      const kind = Array.isArray(c) ? `parts:${c.length}` : typeof c === "string" ? `str:${c.length}` : String(c);
      const empty = isEmpty(c) ? "!" : "";
      const calls = Array.isArray(m?.tool_calls) ? ` calls:${m.tool_calls.length}` : "";
      return `${i}:${m?.role}/${kind}${empty}${calls}`;
    })
    .join(" ");
}
