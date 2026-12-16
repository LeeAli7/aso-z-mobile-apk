/**
 * agentFiles.ts — файлы агента внутри корня ASO.
 *
 * Запись идёт нативным expo-file-system (не shell): coreutils-утилиты в proot
 * ловят SIGSYS на отдельных сисколлах, а `node` в образе отсутствует.
 * Пути блоков [FILE: …] разрешаются только внутри ASO_ROOT.
 */
import { Directory, File } from "expo-file-system";
import { ASO_ROOT, asoUri, ensureAsoTree } from "./storage";

/** Извлекает блоки [FILE:путь] ```lang …``` из ответа модели. */
export function parseFileBlocks(text: string): { path: string; content: string }[] {
  const re = /\[FILE:\s*([^\n\]]+)\]\s*```[^\n]*\n([\s\S]*?)```/g;
  const out: { path: string; content: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push({ path: m[1].trim(), content: m[2] });
  }
  return out;
}

/**
 * Приводит путь из ответа модели к абсолютному пути внутри ASO.
 * Абсолютный путь вне корня и «..» отклоняются: агент не должен писать в
 * /sdcard, /system или мимо хранилища.
 */
export function resolveAgentPath(rel: string): string {
  const raw = String(rel ?? "").trim().replace(/\\/g, "/");
  if (!raw) throw new Error("пустой путь");

  if (raw.startsWith(ASO_ROOT)) {
    const rest = raw.slice(ASO_ROOT.length).replace(/^\/+/, "");
    if (!rest) throw new Error("путь указывает на сам корень ASO");
    if (rest.split("/").includes("..")) throw new Error("путь содержит «..»");
    return `${ASO_ROOT}/${rest}`;
  }
  if (raw.startsWith("/")) throw new Error(`путь вне ASO: ${raw}`);

  const parts = raw.split("/").filter((p) => p && p !== ".");
  if (!parts.length) throw new Error("пустой путь");
  if (parts.includes("..")) throw new Error("путь содержит «..»");
  return `${ASO_ROOT}/${parts.join("/")}`;
}

/** Относительный путь внутри ASO (для показа пользователю). */
export function relativeAgentPath(full: string): string {
  return full.startsWith(`${ASO_ROOT}/`) ? full.slice(ASO_ROOT.length + 1) : full;
}

function ensureDir(full: string): Directory {
  const parent = full.slice(0, full.lastIndexOf("/"));
  const dir = new Directory(asoUri(parent));
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

/** Записать файл агента. Возвращает абсолютный путь. */
export async function writeAgentFile(rel: string, content: string): Promise<string> {
  ensureAsoTree();
  const full = resolveAgentPath(rel);
  const dir = ensureDir(full);
  const name = full.slice(full.lastIndexOf("/") + 1);
  const f = new File(dir, name);
  if (!f.exists) f.create({ intermediates: true });
  f.write(content);
  return full;
}

/** Прочитать файл агента (только текст, с потолком размера). */
export async function readAgentFile(rel: string, maxBytes = 200_000): Promise<string> {
  const full = resolveAgentPath(rel);
  const f = new File(asoUri(full));
  if (!f.exists) throw new Error(`файл не найден: ${relativeAgentPath(full)}`);
  if (typeof f.size === "number" && f.size > maxBytes) {
    throw new Error(`файл больше ${Math.round(maxBytes / 1024)} КБ: ${relativeAgentPath(full)}`);
  }
  return f.textSync();
}

/** Удалить файл агента. */
export async function deleteAgentFile(rel: string): Promise<void> {
  const full = resolveAgentPath(rel);
  const f = new File(asoUri(full));
  if (f.exists) f.delete();
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Длинный вывод команды — в logs/, чтобы не засорять чат.
 * Возвращает абсолютный путь файла.
 */
export async function writeLog(kind: string, text: string): Promise<string> {
  const safeKind = kind.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 24) || "log";
  return writeAgentFile(`logs/${safeKind}-${stamp()}.txt`, text);
}
