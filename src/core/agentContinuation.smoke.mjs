// Смоук-тест автодокрутки агента: сценарий «поищи новости» при сломанном поиске.
// Запуск: node --experimental-strip-types src/core/agentContinuation.smoke.mjs
import { readFileSync } from "node:fs";
import {
  decideContinuation,
  stripAutoPrompts,
  toolResultIndicatesError,
  isAutoPromptMessage,
} from "./agentContinuation.ts";

let failed = 0;
function check(desc, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${desc}${extra ? "  => " + extra : ""}`);
  if (!ok) failed++;
}

function decide(overrides) {
  return decideContinuation({
    text: "",
    toolsUsedInTurn: 0,
    toolCallsInTurn: 0,
    toolErrorInTurn: false,
    autoContinueUsed: false,
    openTodos: false,
    ...overrides,
  });
}

// ── 1. Реальные текстовые ошибки инструментов распознаются ──
const toolErrors = [
  "Команда не выполнена (exit 1)\n$ npm test\nFAIL",
  "ошибка чтения: ENOENT",
  "Ошибка записи: нет места",
  "Не удалось запустить в фоне\n$ npm run dev",
  "Команда остановлена по тайм-ауту (30 с)",
  "Поиск не удался: Не удалось выполнить поиск: Bing RSS — DNS не резолвит хост",
  "tool web_search does not exist",
];
for (const result of toolErrors) {
  check(
    `ошибка инструмента: ${result.split("\n")[0].slice(0, 46)}`,
    toolResultIndicatesError({ ok: true, broken: false, result }),
  );
}
for (const result of ["Файл записан: /tmp/a.txt (12 байт).", "Команда выполнена:\nok", "1. Новость"]) {
  check(
    `успешный результат не ошибка: ${result.split("\n")[0].slice(0, 36)}`,
    !toolResultIndicatesError({ ok: true, broken: false, result }),
  );
}

// ── 2. Сценарий «поищи новости» при сломанном поиске ──
function simulateBrokenNewsSearch() {
  const messages = [{ role: "user", content: "поищи новости" }];
  let autoContinueUsed = false;
  const autoContinueAllowed = true;
  let toolsUsedInTurn = 0;
  let toolCallsInTurn = 0;
  let toolErrorInTurn = false;
  let doneCount = 0;
  let continueCount = 0;
  let finalText = "";

  // Шаг 1: модель вызывает web_search.
  messages.push({
    role: "assistant",
    content: "",
    tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: '{"query":"новости"}' } }],
  });
  const toolResult = {
    ok: true,
    broken: false,
    result:
      "Поиск не удался: Не удалось выполнить поиск: Bing RSS (www.bing.com) — DNS не резолвит хост; " +
      "DuckDuckGo HTML (html.duckduckgo.com) — DNS не резолвит хост",
  };
  toolCallsInTurn += 1;
  toolsUsedInTurn += 1;
  if (toolResultIndicatesError(toolResult)) toolErrorInTurn = true;
  messages.push({ role: "tool", tool_call_id: "c1", name: "web_search", content: toolResult.result });
  check("ошибка web_search распознана как ошибка инструмента", toolErrorInTurn);

  // Шаг 2: модель сообщает об ошибке пользователю коротким финальным текстом.
  finalText =
    "Поиск в интернете сейчас недоступен: не резолвятся хосты Bing и DuckDuckGo. Без поиска свежие новости не посмотреть.";
  const d = decide({
    text: finalText,
    toolsUsedInTurn,
    toolCallsInTurn,
    toolErrorInTurn,
    autoContinueUsed,
    autoContinueAllowed,
    openTodos: true, // даже открытые todo не должны перебить сообщение об ошибке
  });
  if (d.continue) continueCount++;
  messages.push({ role: "assistant", content: finalText });
  doneCount++;
  const savedHistory = stripAutoPrompts(messages);
  return { doneCount, continueCount, finalText, savedHistory, d };
}

const s = simulateBrokenNewsSearch();
check("один финальный ответ", s.doneCount === 1, `done=${s.doneCount}`);
check("ни одной докрутки после сообщения об ошибке", s.continueCount === 0 && !s.d.continue);
check("в истории нет служебных [System: …]", !s.savedHistory.some(isAutoPromptMessage));
check(
  "в истории нет строки «[System: Продолжи…]»",
  !JSON.stringify(s.savedHistory).includes("[System: Продолжи"),
);
check("в UI/истории остался финальный текст", s.savedHistory.at(-1)?.content === s.finalText);

// ── 3. Явные признаки незавершённости и лимит одна докрутка ──
const emptyDecision = decide({ text: "", toolsUsedInTurn: 1, toolCallsInTurn: 1 });
check(
  "пустой ответ после инструмента даёт одну докрутку",
  emptyDecision.continue === true && emptyDecision.reason === "empty_after_tools" && !!emptyDecision.prompt,
);
check(
  "подсказка распознаётся как служебная",
  isAutoPromptMessage({ role: "user", content: emptyDecision.prompt }),
);
const withPrompt = [
  { role: "user", content: "поищи новости" },
  { role: "user", content: emptyDecision.prompt },
  { role: "assistant", content: "Готово." },
];
check("stripAutoPrompts убирает подсказку из сохраняемой истории", !stripAutoPrompts(withPrompt).some(isAutoPromptMessage));

const secondDecision = decide({
  text: "",
  toolsUsedInTurn: 1,
  toolCallsInTurn: 1,
  autoContinueUsed: true,
  openTodos: true,
});
check("максимум одна докрутка за ход", secondDecision.continue === false);

const todoDecision = decide({ text: "Промежуточный результат", toolsUsedInTurn: 1, toolCallsInTurn: 1, openTodos: true });
check(
  "открытые todo без ошибки дают докрутку",
  todoDecision.continue === true && todoDecision.reason === "open_todos",
);

const finalDecision = decide({ text: "Готово, всё сделано.", toolsUsedInTurn: 1, toolCallsInTurn: 1 });
check("после обычного финального ответа докрутки нет", finalDecision.continue === false);

const cronDecision = decide({
  text: "",
  toolsUsedInTurn: 1,
  toolCallsInTurn: 1,
  openTodos: true,
  autoContinueAllowed: false,
});
check("autoContinue:false (крон) не докручивает даже пустой ответ", cronDecision.continue === false);

const staleErrorDecision = decide({
  text: "Не получилось: инструмент вернул ошибку, рассказал пользователю.",
  toolsUsedInTurn: 1,
  toolCallsInTurn: 2,
  toolErrorInTurn: true, // ошибка была раньше, потом успешный служебный шаг
  openTodos: true,
});
check("ошибка инструмента в ходе не перебивается открытыми todo", staleErrorDecision.continue === false);

// ── 4. Статическая проверка проводки в gateway (защита от отвязки) ──
const gw = readFileSync(new URL("./gateway.ts", import.meta.url), "utf8");
check("gateway использует decideContinuation", /decideContinuation\(\{/.test(gw));
check("gateway учитывает autoContinue:false", /autoContinueAllowed/.test(gw));
check("gateway ищет открытые todo только этого хода", /hasOpenTodoItems\(turnStartedAt\)/.test(gw));
check(
  "gateway чистит служебные подсказки в onDone/onError",
  (gw.match(/stripAutoPrompts\(messages\)/g) || []).length >= 5,
);
check("gateway не подставляет старый lastText как финальный ответ", !/const finalText = r\.text \|\| lastText/.test(gw));

console.log(failed ? `\nFAILED ${failed}` : "\nALL PASS");
process.exit(failed ? 1 : 0);
