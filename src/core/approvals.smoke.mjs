// Смоук-тест очереди подтверждений (без React Native):
// запросы одной сессии идут по одному, разные сессии не блокируют друг друга,
// таймер и Стоп считаются от создания запроса, ответ относится только к
// первой карточке своей сессии, таймаут/Стоп дают fail-closed исход.
import {
  getPendingApproval,
  getPendingApprovals,
  resolveApproval,
  showApproval,
  subscribeApprovals,
} from "./approvals.ts";

let failed = 0;
function check(desc, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${desc}${extra ? "  => " + extra : ""}`);
  if (!ok) failed++;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const base = { toolName: "run_command", kinds: ["terminal"], detail: "ls -la", timeoutMs: 5000 };

// 1. Показ, чужой id, ответ своим id.
let changes = 0;
const off = subscribeApprovals(() => { changes += 1; });
const p1 = showApproval({ ...base, sessionId: "s1", kinds: ["terminal", "files", "network"] });
let cur = getPendingApproval("s1");
check("карточка появилась в сессии-владельце", !!cur && cur.sessionId === "s1" && cur.kinds.length === 3);
check("в карточке точный объект (команда)", cur?.detail === "ls -la");
check("подписка получила событие появления", changes >= 1);
const id = cur?.id ?? "";
check("чужой id не решает запрос", resolveApproval("apr_wrong", "once") === false && getPendingApproval("s1")?.id === id);
check("свой id решает once", resolveApproval(id, "once") === true && getPendingApproval("s1") === null);
check("исход once дошёл до ожидающего", (await p1) === "once");

// 2. Очереди разных сессий не блокируют друг друга.
const p2 = showApproval({ ...base, sessionId: "s1", detail: "/tmp/a" });
const p3 = showApproval({ ...base, sessionId: "s2", toolName: "web_search", kinds: ["network"], detail: "новости" });
const first1 = getPendingApproval("s1");
const first2 = getPendingApproval("s2");
check("у каждой сессии свой видимый запрос", first1?.sessionId === "s1" && first2?.sessionId === "s2");
check("второй запрос не подменил первый", getPendingApprovals().length === 2 && first1?.id !== first2?.id);
resolveApproval(first2.id, "session");
check("session дошёл до второй сессии", (await p3) === "session");
check("первая сессия всё ещё ждёт", getPendingApproval("s1")?.id === first1?.id);
resolveApproval(first1.id, "deny");
check("deny дошёл до первой сессии", (await p2) === "deny");

// 3. В одной сессии второй запрос ждёт и не может быть подтверждён до первого.
const pa = showApproval({ ...base, sessionId: "s3", detail: "a" });
const pb = showApproval({ ...base, sessionId: "s3", detail: "b" });
const reqA = getPendingApproval("s3");
const reqB = getPendingApprovals().find((r) => r.detail === "b");
check("первый запрос сессии виден", reqA?.detail === "a");
check("скрытый хвост нельзя подтвердить", resolveApproval(reqB.id, "deny") === false && getPendingApproval("s3")?.id === reqA.id);
resolveApproval(reqA.id, "once");
check("после ответа виден второй запрос той же сессии", (await pa) === "once" && getPendingApproval("s3")?.id === reqB.id);
resolveApproval(reqB.id, "always");
check("always дошёл до второго", (await pb) === "always");

// 4. Таймаут снимает карточку и даёт timeout, а не allow.
const t0 = Date.now();
const p4 = showApproval({ ...base, sessionId: "s4", detail: "sleep 999", timeoutMs: 40, background: true });
check("автозадача помечена в карточке", getPendingApproval("s4")?.background === true);
check("таймаут даёт отказ timeout", (await p4) === "timeout");
check("таймаут снял карточку", getPendingApproval("s4") === null);
check("ожидание ограничено (не зависло)", Date.now() - t0 < 2000);

// 5. Таймер тикает от создания, даже если запрос в хвосте очереди.
const head = showApproval({ ...base, sessionId: "s6", detail: "head", timeoutMs: 300 });
const tq = Date.now();
const tail = showApproval({ ...base, sessionId: "s6", detail: "tail", timeoutMs: 30 });
const tailDecision = await tail;
const tailMs = Date.now() - tq;
check("хвост очереди истекает по своему таймеру", tailDecision === "timeout" && tailMs < 160, `${tailMs}ms`);
check("первый запрос при этом ещё ждёт", getPendingApproval("s6")?.detail === "head");
resolveApproval(getPendingApproval("s6").id, "deny");
check("заголовок очереди завершён", (await head) === "deny");

// 6. Стоп снимает запрос из хвоста очереди немедленно.
const h2 = showApproval({ ...base, sessionId: "s7", detail: "head", timeoutMs: 400 });
const acTail = new AbortController();
const queued = showApproval({ ...base, sessionId: "s7", detail: "tail", timeoutMs: 400, signal: acTail.signal });
const ta = Date.now();
setTimeout(() => acTail.abort(), 15);
const queuedDecision = await queued;
const queuedMs = Date.now() - ta;
check("Стоп в хвосте = cancel сразу", queuedDecision === "cancel" && queuedMs < 160, `${queuedMs}ms`);
check("первый запрос остался видимым", getPendingApproval("s7")?.detail === "head");
resolveApproval(getPendingApproval("s7").id, "once");
check("первый запрос не задет Стопом хвоста", (await h2) === "once");

// 7. Стоп видимой карточки снимает её, следующий запрос становится первым.
const ac = new AbortController();
const p5 = showApproval({ ...base, sessionId: "s8", detail: "top", timeoutMs: 5000, signal: ac.signal });
const next = showApproval({ ...base, sessionId: "s8", detail: "next", timeoutMs: 5000 });
check("до Стопа карточка видна", getPendingApproval("s8")?.detail === "top");
ac.abort();
check("Стоп даёт cancel", (await p5) === "cancel");
check("следующий запрос сразу становится видимым", getPendingApproval("s8")?.detail === "next");
resolveApproval(getPendingApproval("s8").id, "once");
check("следующий завершён", (await next) === "once");

// 8. Уже отменённый сигнал не показывает карточку.
const ac2 = new AbortController();
ac2.abort();
const p6 = showApproval({ ...base, sessionId: "s5", detail: "/x", timeoutMs: 5000, signal: ac2.signal });
check("отменённый до показа сигнал = cancel", (await p6) === "cancel");
check("карточка не мелькала", getPendingApproval("s5") === null);

// 9. Обрезка detail, дефолтный kind, пустая сессия.
const p7 = showApproval({ ...base, sessionId: undefined, kinds: [], detail: "x".repeat(900), timeoutMs: 5000, background: true });
const req7 = getPendingApproval("");
check("detail обрезан до 600", req7?.detail.length === 600);
check("пустой kinds = files", Array.isArray(req7?.kinds) && req7.kinds.length === 1 && req7.kinds[0] === "files");
check("срок считается от создания", req7.expiresAt > req7.createdAt);
resolveApproval(req7.id, "deny");
check("запрос без сессии завершён", (await p7) === "deny");

off();
check("после всех сценариев очередь пуста", getPendingApprovals().length === 0);
console.log(failed === 0 ? "\nALL PASS" : `\nFAILED: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
