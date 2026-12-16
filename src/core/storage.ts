/**
 * storage.ts — единый корень ASO и его состояние.
 *
 * Всё, что агент видит и пишет, лежит в /storage/emulated/0/Aso:
 *   memory/   — память (USER.md, MEMORY.md)
 *   skills/   — навыки
 *   projects/ — папки проектов
 *   files/    — рабочие файлы
 *   logs/     — длинные выводы команд и логи
 *   tmp/      — временное
 *
 * ВАЖНО про пути: expo-file-system (SDK 57) принимает ТОЛЬКО URI вида
 * file:///storage/... . Голый POSIX-путь внутри превращается в
 * File(URI.create("/storage/...")), а это не абсолютный URI — конструктор
 * падает, и любой вызов выглядит как «нет доступа». Поэтому наружу отдаём
 * POSIX-пути, а в API передаём через asoUri().
 *
 * Статус определяется РЕАЛЬНОЙ записью. denied — только реальный отказ
 * системы: нет разрешения «Все файлы» либо EACCES/EPERM. Любая другая
 * ошибка — unavailable с сырым текстом, а не «нет доступа».
 */
import { useEffect, useState } from "react";
import { AppState, Platform } from "react-native";
import { Directory, File, Paths } from "expo-file-system";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  execCapture,
  hasStorageAccess,
  isInstalled as runtimeInstalled,
  openStorageSettings,
} from "../../modules/aso-runtime/src";

export const ASO_ROOT = "/storage/emulated/0/Aso";

/** Подпапки корня. Порядок = порядок в дереве хранилища. */
export const ASO_DIRS = ["memory", "skills", "projects", "files", "logs", "tmp"] as const;
export type AsoDir = (typeof ASO_DIRS)[number];

export type StorageState = "available" | "denied" | "unavailable";

export interface StorageStatus {
  state: StorageState;
  root: string;
  writable: boolean;
  /** Короткая причина для баннера. */
  message: string;
  /** Сырые ошибки проб — чтобы было видно, что именно упало. */
  detail: string;
  /** Что ответила система про «Все файлы». */
  permission: boolean;
  /** Чем подтверждена запись. */
  via: "native" | "runtime" | "none";
  checkedAt: number;
}

const PROBE_NAME = ".aso-write-probe";
const FRESH_MS = 15_000;
const PERMISSION_RE = /EACCES|EPERM|Permission denied|not permitted|InvalidPermission|PermissionException|не разреш/i;

/** POSIX-путь → file:/// URI для expo-file-system. */
export function asoUri(abs: string = ASO_ROOT): string {
  return abs.startsWith("file://") ? abs : `file://${abs}`;
}

/** file:/// URI → POSIX-путь для показа и сравнения. */
export function uriToPath(uri: string): string {
  return uri.startsWith("file://") ? decodeURIComponent(uri.slice("file://".length)) : uri;
}

function describe(e: any): string {
  const msg = String(e?.message ?? e);
  const code = e?.code ? ` [${e.code}]` : "";
  return `${msg}${code}`;
}

let cached: StorageStatus | null = null;
let inflight: Promise<StorageStatus> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* подписчик умер — остальным это не мешает */
    }
  }
}

export function getStorageStatus(): StorageStatus | null {
  return cached;
}

export function subscribeStorage(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Создать корень и подпапки. Ошибка — текстом, а не молчаливым false. */
export function ensureAsoTreeDetailed(): { ok: boolean; error?: string } {
  try {
    const root = new Directory(asoUri(ASO_ROOT));
    if (!root.exists) root.create({ intermediates: true });
    for (const name of ASO_DIRS) {
      const dir = new Directory(root, name);
      if (!dir.exists) dir.create({ intermediates: true });
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: describe(e) };
  }
}

/** Совместимость: true, если дерево на месте. */
export function ensureAsoTree(): boolean {
  return ensureAsoTreeDetailed().ok;
}

/** Нативная проба: пишем, читаем, удаляем. */
function probeNative(): { ok: boolean; error?: string } {
  try {
    const tree = ensureAsoTreeDetailed();
    if (!tree.ok) throw new Error(tree.error || "не удалось создать папки ASO");
    const f = new File(new Directory(asoUri(ASO_ROOT)), PROBE_NAME);
    if (!f.exists) f.create({ intermediates: true });
    f.write(`ok ${Date.now()}`);
    const back = f.textSync();
    f.delete();
    if (!back.startsWith("ok ")) throw new Error("прочитано не то, что записано");
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: describe(e) };
  }
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Проба через уже установленный рантайм (proot). Ничего не доустанавливает. */
async function probeRuntime(): Promise<{ ok: boolean; error?: string }> {
  try {
    if (!(await runtimeInstalled().catch(() => false))) {
      return { ok: false, error: "рантайм не установлен" };
    }
    const root = shq(ASO_ROOT);
    const p = `${root}/${PROBE_NAME}`;
    const cmd = `mkdir -p ${root} && printf ok > ${p} && cat ${p} && rm -f ${p}`;
    const r = await execCapture(cmd, undefined, 20_000);
    if (!r.ok || !String(r.output || "").includes("ok")) {
      return { ok: false, error: r.error || `код ${r.code}` };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: describe(e) };
  }
}

function make(
  state: StorageState,
  message: string,
  detail: string,
  permission: boolean,
  via: StorageStatus["via"],
  checkedAt: number,
): StorageStatus {
  return { state, root: ASO_ROOT, writable: state === "available", message, detail, permission, via, checkedAt };
}

async function probe(): Promise<StorageStatus> {
  const checkedAt = Date.now();
  if (Platform.OS !== "android") {
    return make("unavailable", "Файлы ASO доступны только на Android", "", false, "none", checkedAt);
  }

  const allowed = await hasStorageAccess().catch(() => false);
  const native = probeNative();
  if (native.ok) {
    return make("available", "Доступ к ASO есть", `permission=${allowed}`, allowed, "native", checkedAt);
  }

  const shell = await probeRuntime();
  if (shell.ok) {
    return make(
      "available",
      "Доступ к ASO есть (через рантайм)",
      `нативный API: ${native.error}; permission=${allowed}`,
      allowed,
      "runtime",
      checkedAt,
    );
  }

  const detail = `нативный API: ${native.error || "ok"}; рантайм: ${shell.error || "ok"}; permission=${allowed}`;

  // 1. Разрешения действительно нет — это отказ системы.
  if (!allowed) {
    return make(
      "denied",
      "Разрешение «Все файлы» не выдано — память и файлы ASO не читаются",
      detail,
      false,
      "none",
      checkedAt,
    );
  }

  // 2. Разрешение есть, но система отвечает EACCES/EPERM — тоже отказ.
  const rawBoth = `${native.error ?? ""} ${shell.error ?? ""}`;
  if (PERMISSION_RE.test(rawBoth)) {
    return make(
      "denied",
      "Система отклонила запись в ASO (EACCES/EPERM)",
      detail,
      true,
      "none",
      checkedAt,
    );
  }

  // 3. Всё остальное — не «нет доступа», а поломка: показываем сырой текст.
  return make(
    "unavailable",
    `Запись в ASO не удалась: ${native.error || shell.error || "неизвестная причина"}`,
    detail,
    true,
    "none",
    checkedAt,
  );
}

/** Перепроверить доступ. Кэш на 15 секунд, параллельные вызовы схлопываются. */
export function refreshStorageStatus(force = false): Promise<StorageStatus> {
  if (!force && cached && Date.now() - cached.checkedAt < FRESH_MS) {
    return Promise.resolve(cached);
  }
  if (inflight) return inflight;
  inflight = probe()
    .then((s) => {
      cached = s;
      return s;
    })
    .catch((e: any) => {
      cached = make("unavailable", `Проверка доступа упала: ${describe(e)}`, describe(e), false, "none", Date.now());
      return cached;
    })
    .finally(() => {
      inflight = null;
      emit();
    });
  return inflight;
}

/** Строка для журнала/диагностики: ровно то, что решил probe(). */
export async function storageStatusReport(force = true): Promise<string> {
  const s = await refreshStorageStatus(force);
  return [
    `state=${s.state}`,
    `writable=${s.writable}`,
    `via=${s.via}`,
    `permission=${s.permission}`,
    `root=${s.root}`,
    `message=${s.message}`,
    `detail=${s.detail || "(нет)"}`,
  ].join("\n");
}

/** Открыть системный экран «Все файлы» и перепроверить после возврата. */
export async function requestStorageAccess(): Promise<boolean> {
  const opened = await openStorageSettings().catch(() => false);
  void refreshStorageStatus(true);
  return opened;
}

/** Статус с автоперепроверкой при возврате приложения на экран. */
export function useStorageStatus(): StorageStatus | null {
  const [status, setStatus] = useState<StorageStatus | null>(cached);
  useEffect(() => {
    const unsub = subscribeStorage(() => setStatus(cached));
    void refreshStorageStatus();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void refreshStorageStatus(true);
    });
    return () => {
      unsub();
      sub.remove();
    };
  }, []);
  return status;
}

/**
 * Удаление Vibe без миграции: старые ключи и папка проектов не должны
 * пережить обновление. Флаг — чтобы не чистить AsyncStorage каждый старт.
 */
export async function purgeVibeLegacy(): Promise<void> {
  const FLAG = "aso_vibe_purged_v1";
  try {
    if (await AsyncStorage.getItem(FLAG)) return;
  } catch {
    return;
  }
  try {
    const keys = await AsyncStorage.getAllKeys();
    const old = keys.filter((k) => k === "vibe:projects" || k.startsWith("vibe:msgs:") || k === "aso_saf_vibe_dir");
    for (const k of old) {
      try {
        await AsyncStorage.removeItem(k);
      } catch {
        /* один ключ не удалился — остальные всё равно чистим */
      }
    }
  } catch {
    /* ключей нет — нечего чистить */
  }
  try {
    const dir = new Directory(Paths.document, "vibe");
    if (dir.exists) dir.delete();
  } catch {
    /* папки нет — и хорошо */
  }
  try {
    await AsyncStorage.setItem(FLAG, "1");
  } catch {
    /* флаг не сохранился — попробуем на следующем старте */
  }
}
