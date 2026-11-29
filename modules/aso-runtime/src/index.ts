// AsoRuntime — JS-мост к встроенному Linux-рантайму.
// Нативный модуль AsoRuntime (Android, Kotlin): см. android/…/AsoRuntimeModule.kt

import { requireOptionalNativeModule } from "expo-modules-core";
import type { EventSubscription } from "expo-modules-core";

// ── Типы ──────────────────────────────────────────────────────────────────

export interface ExecResult {
  sessionId: number;
  pid: number;
  error?: string;
}

export interface OutputEvent {
  sessionId: number;
  data: string;
}

export interface ExitEvent {
  sessionId: number;
  code: number;
}

export interface AsoRuntimeNative {
  isInstalled(): Promise<boolean>;
  install(): Promise<{ ok: boolean; prefix?: string; error?: string }>;
  exec(cmd: string, cwd?: string): Promise<ExecResult>;
  kill(sessionId: number): Promise<boolean>;
  execCapture(cmd: string, cwd?: string, timeoutMs?: number): Promise<{ ok: boolean; output: string; code: number; error?: string; timedOut?: boolean }>;
  hasStorageAccess?(): Promise<boolean>;
  openStorageSettings?(): Promise<boolean>;
  openBatterySettings?(): Promise<boolean>;
  openNotificationSettings?(): Promise<boolean>;
  resetBootstrap?(): Promise<boolean>;
  getRuntimeMode?(): string;
  /** Foreground-служба: держать процесс живым, пока идёт работа агента. */
  keepAlive?(on: boolean): boolean;
}

type AsoRuntimeEvents = {
  onOutput: (e: OutputEvent) => void;
  onExit: (e: ExitEvent) => void;
};

/** SDK 52+: requireNativeModule возвращает объект-EventEmitter — addListener типизируется картой событий.
 *  requireOptionalNativeModule: на web/платформах без нативного модуля возвращает null вместо throw —
 *  иначе импорт роняет всё приложение (белый экран). isAvailable() проверяет наличие. */
const native = requireOptionalNativeModule<AsoRuntimeNative>("AsoRuntime") as (AsoRuntimeNative & {
  addListener: <K extends keyof AsoRuntimeEvents>(name: K, l: AsoRuntimeEvents[K]) => EventSubscription;
}) | null;

/** Рантайм доступен только на Android (bootstrap физически в APK). */
export function isAvailable(): boolean {
  try {
    return !!native;
  } catch {
    return false;
  }
}

/** На web/не-Android модуля нет — бросаем понятную ошибку вместо TS-падения и белого экрана. */
function requireNative(): NonNullable<typeof native> {
  if (!native) throw new Error("AsoRuntime недоступен: нативный модуль есть только в Android-сборке");
  return native;
}

export function isInstalled(): Promise<boolean> {
  return requireNative().isInstalled();
}

export async function installBootstrap(): Promise<string> {
  const r = await requireNative().install();
  if (!r.ok) throw new Error(r.error || "bootstrap install failed");
  return r.prefix ?? "";
}

export function exec(cmd: string, cwd?: string): Promise<ExecResult> {
  return requireNative().exec(cmd, cwd);
}

export function kill(sessionId: number): Promise<boolean> {
  return requireNative().kill(sessionId);
}

/** Команда одним вызовом: вывод + код завершения. Без событий (нет гонки onExit). */
export function execCapture(
  cmd: string,
  cwd?: string,
  timeoutMs?: number,
): Promise<{ ok: boolean; output: string; code: number; error?: string; timedOut?: boolean }> {
  return requireNative().execCapture(cmd, cwd, timeoutMs);
}

/** Есть ли доступ «Все файлы» / запись в хранилище (Android). */
export function hasStorageAccess(): Promise<boolean> {
  return native ? native.hasStorageAccess?.().catch(() => false) ?? Promise.resolve(false) : Promise.resolve(false);
}

/** Открыть системный экран разрешения «Все файлы» (Android 11+). */
export function openStorageSettings(): Promise<boolean> {
  return native ? native.openStorageSettings?.().catch(() => false) ?? Promise.resolve(false) : Promise.resolve(false);
}

/** Открыть список «Оптимизация батареи» (Android 6+, без permission в манифесте). */
export function openBatterySettings(): Promise<boolean> {
  return native ? native.openBatterySettings?.().catch(() => false) ?? Promise.resolve(false) : Promise.resolve(false);
}

/** Открыть системные настройки уведомлений приложения (Android 8+). */
export function openNotificationSettings(): Promise<boolean> {
  return native
    ? native.openNotificationSettings?.().catch(() => false) ?? Promise.resolve(false)
    : Promise.resolve(false);
}

/** Переустановить среду: сброс маркера bootstrap → следующая команда распакует заново. */
export function resetBootstrap(): Promise<boolean> {
  return native ? native.resetBootstrap?.().catch(() => false) ?? Promise.resolve(false) : Promise.resolve(false);
}

/** Текущий режим среды: "proot" | "bootstrap" | "toybox" | "detecting" | "unknown". */
export function getRuntimeMode(): string {
  try {
    return native?.getRuntimeMode?.() ?? "unknown";
  } catch {
    return "unknown";
  }
}

export function onOutput(listener: (e: OutputEvent) => void): EventSubscription {
  return requireNative().addListener("onOutput", listener);
}

export function onExit(listener: (e: ExitEvent) => void): EventSubscription {
  return requireNative().addListener("onExit", listener);
}
/**
 * Держать процесс живым на время работы агента.
 *
 * Android замораживает JS, когда приложение в фоне, и открытый HTTP-поток
 * умирает вместе с ним. Foreground-служба (уведомление «Агент Aso активен»)
 * не даёт системе усыпить процесс, пока идёт ход: ответ, размышления и
 * цепочка инструментов продолжаются, даже если пользователь свернул Aso.
 * Когда работы нет — службу гасим, чтобы не висело уведомление и не жрало
 * батарею. На web/iOS — no-op.
 */
export function keepAlive(on: boolean): void {
  try {
    native?.keepAlive?.(on);
  } catch {
    /* служба не критична: без неё работа идёт, просто может уснуть в фоне */
  }
}
