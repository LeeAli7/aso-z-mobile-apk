/**
 * filePaths.ts — пути файловых инструментов агента.
 *
 * Пользовательские папки не ограничены (можно писать в Download, Documents,
 * любую названную пользователем папку). Защищены только системные каталоги
 * /data, /system, /proc, /dev, /sys.
 *
 * Если место не названо (простое имя файла или относительный путь без
 * известной папки), файл кладётся в /storage/emulated/0/Aso/files.
 * Явно указанная пользователем папка (абсолютный путь, Download/Documents/…,
 * files/…, projects/…) сохраняется — её не подменяем на Aso/files.
 */

export const STORAGE_ROOT = "/storage/emulated/0";
export const ASO_ROOT = `${STORAGE_ROOT}/Aso`;
export const ASO_FILES_DIR = `${ASO_ROOT}/files`;

const ASO_TOP_DIRS = new Set(["memory", "skills", "projects", "files", "logs", "tmp"]);
const SHARED_DIRS = new Set([
  "Download", "Documents", "Pictures", "DCIM", "Music", "Movies", "Android",
  "Alarms", "Notifications", "Podcasts", "Ringtones",
]);
const BLOCKED_ROOTS = ["/data", "/system", "/proc", "/dev", "/sys"];

/** Схлопывает . и .. в абсолютном POSIX-пути. */
export function normalizeAbsPath(raw: string): string {
  const parts = String(raw ?? "")
    .split("/")
    .reduce<string[]>((acc, part) => {
      if (!part || part === ".") return acc;
      if (part === "..") { acc.pop(); return acc; }
      acc.push(part);
      return acc;
    }, []);
  return "/" + parts.join("/");
}

export type ResolvedToolPath =
  | { path: string; error?: undefined }
  | { path?: undefined; error: string };

/**
 * Разрешает путь write_file/read_file/list_files в абсолютный POSIX-путь.
 * fallbackDir — куда писать, если место не названо (по умолчанию Aso/files).
 */
export function resolveFileToolPath(raw: string, fallbackDir = ASO_FILES_DIR): ResolvedToolPath {
  let p = String(raw ?? "").trim();
  if (!p) p = fallbackDir;
  // Пути подставляются в shell-команды: кавычки/метасимволы ломают команду.
  if (/["`$;|&\n\r]/.test(p)) return { error: "ошибка: в пути есть недопустимые символы" };
  let abs: string;
  if (p === "~" || p === "~/") abs = STORAGE_ROOT;
  else if (p.startsWith("~/")) abs = `${STORAGE_ROOT}/${p.slice(2)}`;
  else if (p.startsWith("/")) abs = p;
  else if (p === "." || p.startsWith("./") || p === ".." || p.startsWith("../")) abs = `${fallbackDir}/${p}`;
  else {
    const first = p.split("/")[0];
    if (first === "Aso") abs = `${STORAGE_ROOT}/${p}`;
    else if (ASO_TOP_DIRS.has(first)) abs = `${ASO_ROOT}/${p}`;
    else if (SHARED_DIRS.has(first)) abs = `${STORAGE_ROOT}/${p}`;
    else abs = `${fallbackDir}/${p}`;
  }
  const norm = normalizeAbsPath(abs);
  if (BLOCKED_ROOTS.some((b) => norm === b || norm.startsWith(`${b}/`))) {
    return { error: "ошибка: системный путь защищён" };
  }
  return { path: norm };
}
