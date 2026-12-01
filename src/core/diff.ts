/**
 * Дифф для карточки правки файла.
 *
 * Задача не «показать весь файл», а показать МЕСТО правки: строки вокруг
 * изменения, удалённые и добавленные. Поэтому:
 *  1) срезаем общий префикс и суффикс — обычно правка занимает 2–5 строк, и
 *     сравнивать приходится только их;
 *  2) середину сравниваем LCS по строкам (честный дифф, без «всё удалено,
 *     всё добавлено»);
 *  3) если середина всё равно огромная (файл переписан целиком) — не
 *     умираем на O(n·m): показываем блок как удалено/добавлено с потолком.
 *
 * Всё считается на телефоне, без запросов.
 */

export type DiffKind = "ctx" | "add" | "del";

export interface DiffRow {
  kind: DiffKind;
  /** Номер строки в старом файле (у добавленных — undefined). */
  oldNo?: number;
  /** Номер строки в новом файле (у удалённых — undefined). */
  newNo?: number;
  text: string;
}

export interface DiffResult {
  /** Строки для показа: контекст вокруг правки + изменения. */
  rows: DiffRow[];
  added: number;
  removed: number;
  /** Сколько строк контекста не показано (дальше от правки). */
  hidden: number;
  /** Сколько строк изменения не влезло в потолок (для огромных правок). */
  hiddenChanges: number;
  /** Строк в файле после правки (для новой версии). */
  total: number;
}

/** Сколько строк контекста держим с каждой стороны правки. */
const CONTEXT = 2;
/** Потолок строк в одном показе — чтобы не рендерить тысячу. */
const MAX_ROWS = 400;
/** Потолок размера середины для LCS: 600×600 = 360k сравнений, это ~10 мс. */
const MAX_LCS = 600;

function split(text: string): string[] {
  if (!text) return [];
  // \r\n → \n, финальный перевод строки не считаем отдельной строкой
  const s = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = s.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** LCS-дифф двух небольших массивов строк. */
function lcsDiff(a: string[], b: string[], aOff: number, bOff: number): DiffRow[] {
  const n = a.length;
  const m = b.length;
  const table: Uint16Array[] = [];
  for (let i = 0; i <= n; i++) table.push(new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "ctx", oldNo: aOff + i + 1, newNo: bOff + j + 1, text: a[i] });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push({ kind: "del", oldNo: aOff + i + 1, text: a[i] });
      i++;
    } else {
      out.push({ kind: "add", newNo: bOff + j + 1, text: b[j] });
      j++;
    }
  }
  while (i < n) {
    out.push({ kind: "del", oldNo: aOff + i + 1, text: a[i] });
    i++;
  }
  while (j < m) {
    out.push({ kind: "add", newNo: bOff + j + 1, text: b[j] });
    j++;
  }
  return out;
}

/**
 * Дифф двух текстов.
 * `maxRows` — потолок строк в ответе (по умолчанию 400).
 */
export function diffText(oldText: string, newText: string, maxRows = MAX_ROWS): DiffResult {
  const a = split(oldText);
  const b = split(newText);

  // 1. общий префикс
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  // 2. общий суффикс (не залезая в префикс)
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  ) suf++;

  const aMid = a.slice(pre, a.length - suf);
  const bMid = b.slice(pre, b.length - suf);

  let mid: DiffRow[];
  if (aMid.length <= MAX_LCS && bMid.length <= MAX_LCS) {
    mid = lcsDiff(aMid, bMid, pre, pre);
  } else {
    // Файл переписан целиком — не сравниваем, просто показываем блок.
    mid = [
      ...aMid.map((t, i): DiffRow => ({ kind: "del", oldNo: pre + i + 1, text: t })),
      ...bMid.map((t, i): DiffRow => ({ kind: "add", newNo: pre + i + 1, text: t })),
    ];
  }

  let added = 0;
  let removed = 0;
  for (const r of mid) {
    if (r.kind === "add") added++;
    else if (r.kind === "del") removed++;
  }

  // Ничего не поменялось — показывать нечего (карточку не рисуем).
  if (added === 0 && removed === 0) {
    return { rows: [], added: 0, removed: 0, hidden: 0, hiddenChanges: 0, total: b.length };
  }

  // 3. контекст: по 2 строки с каждой стороны
  const bStart = Math.max(0, pre - CONTEXT);
  const before = a.slice(bStart, pre).map(
    (t, i): DiffRow => ({ kind: "ctx", oldNo: bStart + i + 1, newNo: bStart + i + 1, text: t }),
  );
  const afterStart = a.length - suf;
  const after = a.slice(afterStart, Math.min(a.length, afterStart + CONTEXT)).map(
    (t, i): DiffRow => ({ kind: "ctx", oldNo: afterStart + i + 1, newNo: b.length - suf + i + 1, text: t }),
  );

  let rows = [...before, ...mid, ...after];
  // Непоказанные строки: то, что осталось за пределами контекста.
  const hidden = Math.max(0, pre - CONTEXT) + Math.max(0, suf - CONTEXT);
  let hiddenChanges = 0;
  if (rows.length > maxRows) {
    // Режем длинные серии добавлений/удалений, сохраняя голову и хвост.
    hiddenChanges = rows.length - maxRows;
    rows = rows.slice(0, maxRows);
  }

  return { rows, added, removed, hidden, hiddenChanges, total: b.length };
}

export interface ToolDiff extends DiffResult {
  path: string;
  /** Файл создан с нуля (write_file), а не отредактирован. */
  fresh: boolean;
}

/** Разбирает аргументы инструмента и считает дифф. null — нечего показывать. */
export function diffForTool(name: string, argsJson: string | undefined, maxRows = MAX_ROWS): ToolDiff | null {
  if (!argsJson) return null;
  let a: any;
  try {
    a = JSON.parse(argsJson);
  } catch {
    return null;
  }
  if (!a || typeof a !== "object") return null;
  const path = String(a.path ?? a.file ?? a.filePath ?? "");
  const n = String(name || "").toLowerCase();

  if (n.includes("write")) {
    const content = typeof a.content === "string" ? a.content : "";
    if (!content) return null;
    // write_file может и перезаписать существующий файл, но старого текста у
    // нас нет — честно показываем как новое содержимое.
    const d = diffText("", content, maxRows);
    return { ...d, path, fresh: true };
  }
  if (n.includes("edit") || n.includes("patch")) {
    const oldS = typeof a.oldString === "string" ? a.oldString : typeof a.old_string === "string" ? a.old_string : "";
    const newS = typeof a.newString === "string" ? a.newString : typeof a.new_string === "string" ? a.new_string : "";
    if (!oldS && !newS) return null;
    const d = diffText(oldS, newS, maxRows);
    return { ...d, path, fresh: false };
  }
  return null;
}

/** Короткая мини-карта: до `slots` штрихов в порядке строк. */
export function minimap(rows: DiffRow[], slots = 8): DiffKind[] {
  if (rows.length === 0) return [];
  if (rows.length <= slots) return rows.map((r) => r.kind);
  const out: DiffKind[] = [];
  for (let i = 0; i < slots; i++) {
    const start = Math.floor((i * rows.length) / slots);
    const end = Math.max(start + 1, Math.floor(((i + 1) * rows.length) / slots));
    const slice = rows.slice(start, end);
    out.push(slice.some((r) => r.kind === "add") ? "add" : slice.some((r) => r.kind === "del") ? "del" : "ctx");
  }
  return out;
}
