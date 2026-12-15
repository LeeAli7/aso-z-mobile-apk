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
 * Статус определяется РЕАЛЬНОЙ записью, а не только флагом разрешения:
 * нативный файловый API пишет пробный файл, если не смог — пробуем рантайм
 * (он уже установлен), и лишь потом решаем denied/unavailable.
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
  /** Человеческая причина — для баннера и журнала. */
  message: string;
  /** Чем подтверждена запись. */
  via: "native" | "runtime" | "none";
  checkedAt: number;
}

const PROBE_NAME = ".aso-write-probe";
const FRESH_MS = 15_000;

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

/** Создать корень и подпапки. Возвращает true, если дерево на месте. */
export function ensureAsoTree(): boolean {
  try {
    const root = new Directory(ASO_ROOT);
    if (!root.exists) root.create({ intermediates: true });
    for (const name of ASO_DIRS) {
      const dir = new Directory(root, name);
      if (!dir.exists) dir.create({ intermediates: true });
    }
    return true;
  } catch {
    return false;
  }
}

/** Нативная проба: пишем, читаем, удаляем. */
function probeNative(): { ok: boolean; error?: string } {
  try {
    if (!ensureAsoTree()) throw new Error("не удалось создать папки ASO");
    const f = new File(new Directory(ASO_ROOT), PROBE_NAME);
    if (!f.exists) f.create({ intermediates: true });
    f.write(`ok ${Date.now()}`);
    const back = f.textSync();
    f.delete();
    if (!back.startsWith("ok ")) throw new Error("прочитано не то, что записано");
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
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
    return { ok: false, error: String(e?.message || e) };
  }
}

async function probe(): Promise<StorageStatus> {
  const checkedAt = Date.now();
  if (Platform.OS !== "android") {
    return {
      state: "unavailable",
      root: ASO_ROOT,
      writable: false,
      message: "Файлы ASO доступны только на Android",
      via: "none",
      checkedAt,
    };
  }

  const native = probeNative();
  if (native.ok) {
    return { state: "available", root: ASO_ROOT, writable: true, message: "Доступ к ASO есть", via: "native", checkedAt };
  }

  const shell = await probeRuntime();
  if (shell.ok) {
    return {
      state: "available",
      root: ASO_ROOT,
      writable: true,
      message: "Доступ к ASO есть (через рантайм)",
      via: "runtime",
      checkedAt,
    };
  }

  const allowed = await hasStorageAccess().catch(() => false);
  if (!allowed) {
    return {
      state: "denied",
      root: ASO_ROOT,
      writable: false,
      message: "Разрешение «Все файлы» отозвано — память и файлы ASO не читаются",
      via: "none",
      checkedAt,
    };
  }

  // Разрешение формально есть, а запись не идёт: другое, не про отзыв.
  return {
    state: "unavailable",
    root: ASO_ROOT,
    writable: false,
    message: `Запись в ASO не удалась: ${native.error || shell.error || "неизвестная причина"}`,
    via: "none",
    checkedAt,
  };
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
      cached = {
        state: "unavailable",
        root: ASO_ROOT,
        writable: false,
        message: `Проверка доступа упала: ${String(e?.message || e)}`,
        via: "none",
        checkedAt: Date.now(),
      };
      return cached;
    })
    .finally(() => {
      inflight = null;
      emit();
    });
  return inflight;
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
