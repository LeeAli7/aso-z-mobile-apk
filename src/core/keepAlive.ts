/**
 * keepAlive.ts — «не спать, пока идёт работа».
 *
 * Android замораживает JS, когда приложение уходит в фон, и открытый
 * HTTP-поток умирает вместе с потоком. Foreground-служба AsoRuntimeService
 * (уведомление «Работаю над задачей») не даёт системе усыпить процесс.
 *
 * Держим её ровно столько, сколько есть работы: каждый активный ход агента,
 * каждая фоновая задача и задача по расписанию ставят свою метку. Как только
 * меток не осталось — служба гасится, уведомление исчезает, приложение спит.
 *
 * На web/iOS вызовы ничего не делают.
 */
import { keepAlive as nativeKeepAlive } from "../../modules/aso-runtime/src";

const busy = new Set<string>();

function sync() {
  try {
    nativeKeepAlive(busy.size > 0);
  } catch {
    /* без службы работа идёт, просто может уснуть в фоне */
  }
}

/** Поставить/снять метку работы. Ключ должен быть уникальным на каждый ход. */
export function wake(key: string, on: boolean): void {
  if (!key) return;
  const had = busy.has(key);
  if (on && !had) {
    busy.add(key);
    if (busy.size === 1) sync();
  } else if (!on && had) {
    busy.delete(key);
    if (busy.size === 0) sync();
  }
}

/** Уникальный ключ хода. */
export function wakeKey(prefix = "run"): string {
  return `${prefix}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Страховка: если работы нет, а служба всё ещё висит (обещание умерло, ключ
 * потерялся при перезагрузке JS) — гасим её ещё раз. Вызов идемпотентный.
 */
export function ensureServiceIdle(): void {
  if (busy.size === 0) sync();
}

/** Сколько работ сейчас держат процесс (для диагностики). */
export function wakeCount(): number {
  return busy.size;
}
