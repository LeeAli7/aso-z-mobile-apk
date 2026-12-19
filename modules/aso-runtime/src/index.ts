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

export interface ApprovalDecisionEvent {
  id: string;
  decision: string;
}

export interface ExitReason {
  /** Момент выхода (мс). */
  when: number;
  /** 1 self, 2 signaled, 3 low memory, 4 crash, 5 ANR, 9 user request… */
  reason: number;
  description: string;
  importance: number;
  status: number;
}

export interface ServiceState {
  running: boolean;
  error: string;
  /** Держит ли служба CPU (PARTIAL_WAKE_LOCK). */
  wakelock?: boolean;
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
  /** Состояние службы: работает ли и почему не поднялась. */
  serviceState?(): ServiceState;
  /** Освобождено ли приложение от оптимизации батареи. */
  isIgnoringBatteryOptimizations?(): Promise<boolean>;
  /** Системный диалог «разрешить работу в фоне». */
  requestIgnoreBatteryOptimizations?(): Promise<boolean>;
  /** Почему завершился прошлый процесс (Android 11+). */
  lastExitReasons?(): Promise<ExitReason[]>;
  /** Системное уведомление (задача готова / сбой). */
  notify?(title: string, body: string, tag?: string): boolean;
  cancelNotify?(tag?: string): boolean;
  /** Уведомление с кнопками подтверждения инструмента. */
  notifyApproval?(title: string, body: string, approvalId: string, allowLabel: string, denyLabel: string): boolean;
  cancelApprovalNotify?(approvalId: string): boolean;
  /** Забрать решение кнопки уведомления (одноразово): once/deny или пусто. */
  takeApprovalDecision?(approvalId: string): string;
}

type AsoRuntimeEvents = {
  onOutput: (e: OutputEvent) => void;
  onExit: (e: ExitEvent) => void;
  onApprovalDecision: (e: ApprovalDecisionEvent) => void;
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

/** Решение из кнопки уведомления подтверждения (приходит даже в фоне). */
export function onApprovalDecision(
  listener: (e: ApprovalDecisionEvent) => void,
): EventSubscription | null {
  return native?.addListener("onApprovalDecision", listener) ?? null;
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

/**
 * Показать системное уведомление о результате работы агента.
 *
 * Нужно, когда человек свернул Aso и ушёл: иначе об ответе он узнает только
 * открыв приложение. На web/iOS (или на старом APK без метода) — тихий no-op,
 * поэтому вызывать можно всегда.
 */
export function notifyResult(title: string, body: string, tag?: string): boolean {
  try {
    return native?.notify?.(title, body, tag) ?? false;
  } catch {
    return false;
  }
}

/** Снять уведомление (человек уже открыл чат и прочитал). */
export function cancelResultNotify(tag?: string): void {
  try {
    native?.cancelNotify?.(tag);
  } catch {
    /* не критично */
  }
}

/** Есть ли метод уведомлений в этой сборке APK (старые сборки — нет). */
export function canNotify(): boolean {
  try {
    return typeof native?.notify === "function";
  } catch {
    return false;
  }
}

/** Уведомление с кнопками «Разрешить»/«Отклонить» для запроса подтверждения. */
export function notifyApproval(
  title: string,
  body: string,
  approvalId: string,
  allowLabel: string,
  denyLabel: string,
): boolean {
  try {
    return native?.notifyApproval?.(title, body, approvalId, allowLabel, denyLabel) ?? false;
  } catch {
    return false;
  }
}

export function cancelApprovalNotify(approvalId: string): void {
  try {
    native?.cancelApprovalNotify?.(approvalId);
  } catch {
    /* не критично */
  }
}

export function takeApprovalDecision(approvalId: string): "once" | "deny" | null {
  try {
    const d = native?.takeApprovalDecision?.(approvalId);
    return d === "once" || d === "deny" ? d : null;
  } catch {
    return null;
  }
}

export function canApprovalNotify(): boolean {
  try {
    return typeof native?.notifyApproval === "function";
  } catch {
    return false;
  }
}

/** Состояние foreground-службы в этой сборке (null — старый APK без метода). */
export function serviceState(): ServiceState | null {
  try {
    return native?.serviceState?.() ?? null;
  } catch {
    return null;
  }
}

/** Освобождено ли приложение от оптимизации батареи (true на старых APK). */
export async function isIgnoringBatteryOptimizations(): Promise<boolean> {
  try {
    return (await native?.isIgnoringBatteryOptimizations?.()) ?? true;
  } catch {
    return true;
  }
}

/** Системный диалог «разрешить работу в фоне»; true — уже разрешено/показан. */
export async function requestIgnoreBatteryOptimizations(): Promise<boolean> {
  try {
    return (await native?.requestIgnoreBatteryOptimizations?.()) ?? false;
  } catch {
    return false;
  }
}

/** История выходов процесса: почему Android убил прошлый запуск (Android 11+). */
export async function lastExitReasons(): Promise<ExitReason[]> {
  try {
    return (await native?.lastExitReasons?.()) ?? [];
  } catch {
    return [];
  }
}
