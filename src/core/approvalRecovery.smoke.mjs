// Смоук восстановления после перезапуска при ожидании подтверждения.
import { closeInterruptedApprovals } from "./approvalRecovery.ts";

let failed = 0;
function check(desc, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${desc}${extra ? "  => " + extra : ""}`);
  if (!ok) failed++;
}

function req(id, sessionId, toolName, detail = "") {
  return {
    id, sessionId, toolName, kinds: ["terminal"], detail,
    createdAt: 1, expiresAt: 2, background: false,
  };
}

// 1. Ход на подтверждении закрывается: флаги сняты, причина в ленте,
//    agentHistory очищена, cron получает результат отказа.
const sessions = [
  {
    id: "s1",
    messages: [
      { id: "u1", role: "user", content: "сделай", pending: true, failed: true, interrupted: true },
      { id: "a1", role: "assistant", content: "", streaming: true },
      { id: "t1", role: "assistant", content: "", tool: "run_command", toolState: "loading" },
    ],
    agentHistory: [{ role: "assistant", tool_calls: [{ id: "c1" }] }],
  },
  {
    id: "s2",
    messages: [{ id: "u2", role: "user", content: "другое", pending: true }],
  },
  {
    id: "s3",
    cron: true,
    cronJobId: "job7",
    messages: [{ id: "u3", role: "user", content: "крон", pending: true }],
  },
];
const stale = [
  req("a1", "s1", "run_command", "rm -rf tmp"),
  req("a2", "s1", "write_file", "/x"),
  req("a3", "s3", "run_command", "echo 1"),
];
const res = closeInterruptedApprovals(sessions, stale, "ru");
check("отмечено изменение", res.changed === true);
const s1 = sessions[0];
const u1 = s1.messages.find((m) => m.id === "u1");
check("pending у вопроса снят", u1.pending === false);
check("failed снят (не предлагает авто-повтор)", !("failed" in u1));
check("interrupted снят (не продолжаем сами)", !("interrupted" in u1));
check("streaming погашен", s1.messages.find((m) => m.id === "a1").streaming === false);
check("toolState loading закрыт", s1.messages.find((m) => m.id === "t1").toolState === "done");
check("agentHistory сброшена", Array.isArray(s1.agentHistory) && s1.agentHistory.length === 0);
const note = s1.messages[s1.messages.length - 1];
check("причина понятна в ленте", note.role === "assistant" && /перезапустилось/.test(note.content) && /run_command/.test(note.content));
check("в причине есть команда", /rm -rf tmp/.test(note.content));
check("другая сессия не тронута", sessions[1].messages[0].pending === true && sessions[1].messages.length === 1);
check("результат крона записан", res.cronResults.length === 1 && res.cronResults[0].jobId === "job7");
check("в результате крона причина", /перезапустилось.*run_command/.test(res.cronResults[0].result));

// 2. Нет снимка — ничего не меняем.
const untouched = [{ id: "sx", messages: [{ role: "user", pending: true }] }];
const empty = closeInterruptedApprovals(untouched, [], "ru");
check("без снимка changed=false", empty.changed === false && empty.cronResults.length === 0);
check("без снимка сообщения на месте", untouched[0].messages.length === 1);

// 3. Английская причина.
const enSessions = [{ id: "e1", messages: [{ role: "user", content: "hi", pending: true }] }];
closeInterruptedApprovals(enSessions, [req("ae", "e1", "web_search", "news")], "en");
const enNote = enSessions[0].messages[1].content;
check("en-причина", /restarted/.test(enNote) && /web_search/.test(enNote));

// 4. Несколько инструментов перечисляются без дублей.
const many = [{ id: "m1", messages: [{ role: "user", content: "x", pending: true }] }];
closeInterruptedApprovals(many, [req("x1", "m1", "run_command"), req("x2", "m1", "run_command"), req("x3", "m1", "write_file")], "ru");
const mnote = many[0].messages[1].content;
check("инструменты без дублей", (mnote.match(/run_command/g) || []).length === 1 && /write_file/.test(mnote));

// 5. Повторный проход по тому же снимку не дублирует заметку.
const repeat = [{ id: "r1", messages: [{ role: "user", content: "x", pending: true }] }];
const staleR = [req("same-id", "r1", "run_command")];
closeInterruptedApprovals(repeat, staleR, "ru");
const afterFirst = repeat[0].messages.length;
closeInterruptedApprovals(repeat, staleR, "ru");
check("заметка не дублируется", repeat[0].messages.length === afterFirst);

console.log(failed === 0 ? "\nALL PASS" : `\nFAILED: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
