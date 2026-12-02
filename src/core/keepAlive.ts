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
import {
  keepAlive as nativeKeepAlive,
  serviceState,
  isIgnoringBatteryOptimizations,
  requestIgnoreBatteryOptimizations,
  lastExitReasons,
} from "../../modules/aso-runtime/src";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { trace } from "./trace";

const busy = new Set<string>();

/** Спрашивали ли уже про исключение из батарейной оптимизации (один раз на установку). */
const ASKED_BATTERY = "aso.batteryExempt.asked.v1";

const EXIT_REASON: Record<number, string> = {
  1: "закрыт самим приложением",
  2: "убит сигналом",
  3: "не хватило памяти",
  4: "краш",
  5: "ANR (не отвечал)",
  6: "сбой инициализации",
  7: "смена разрешений",
  8: "избыточный расход ресурсов",
  9: "закрыт пользователем",
  10: "остановлен пользователем",
  11: "умерла зависимость",
  12: "завершён",
  13: "сбой загрузки",
  14: "сбой инициализации",
};

function sync() {
  const on = busy.size > 0;
  try {
    nativeKeepAlive(on);
  } catch {
    /* без службы работа идёт, просто может уснуть в фоне */
  }
  // startForeground асинхронный: фиксируем через пару секунд, поднялась ли
  // служба. Если система отказала — это и есть причина «замирает в фоне».
  if (on) {
    setTimeout(() => {
      console.log(`[fgs] ${serviceLine()}`);
    }, 2000);
  }
}

/** Одна строка состояния службы — для лога и диагностики. */
export function serviceLine(): string {
  const st = serviceState();
  const err = st?.error ? ` (${st.error})` : "";
  const what = st ? (st.running ? "работает" : "НЕ работает") : "нет метода";
  const cpu = st && st.running ? (st.wakelock ? " · cpu держим" : " · cpu НЕ держим") : "";
  return `служба: ${what}${err}${cpu} · работ: ${busy.size}`;
}

/** Поставить/снять метку работы. Ключ должен быть уникальным на каждый ход. */
export function wake(key: string, on: boolean): void {
  if (!key) return;
  const had = busy.has(key);
  if (on && !had) {
    busy.add(key);
    if (busy.size === 1) {
      sync();
      // Метка поставлена — служба должна подняться. Пишем сразу: если в фоне
      // журнал оборвётся, эта строка покажет, дошло ли дело до native.
      trace("app", `служба: старт · ${serviceLine()}`);
    }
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

/**
 * Попросить систему не оптимизировать батарею — один раз на установку.
 *
 * Без этого исключения вендорские прошивки (и сам Android в Doze) убивают
 * процесс даже с foreground-службой: служба не спасает от «спящего» режима.
 * Системный диалог показываем ровно один раз; если человек отказал — больше
 * не пристаём (разрешение можно включить вручную в настройках).
 */
export async function ensureBatteryExemption(): Promise<void> {
  try {
    if (await isIgnoringBatteryOptimizations()) return;
    if (await AsyncStorage.getItem(ASKED_BATTERY)) return;
    await AsyncStorage.setItem(ASKED_BATTERY, "1");
    await requestIgnoreBatteryOptimizations();
  } catch {
    /* диагностика не критична */
  }
}

/**
 * Строка для лога: жива ли служба, есть ли батарейное исключение и почему
 * завершился прошлый процесс. Вызывается на старте — если Android снова убил
 * Aso, в логе будет причина, а не догадки.
 */
export async function serviceDiagnostics(): Promise<string> {
  const bits: string[] = [];
  const st = serviceState();
  if (!st) {
    bits.push("служба: метод недоступен (APK без диагностики)");
  } else {
    bits.push(`служба: ${st.running ? "работает" : "не работает"}${st.error ? ` (${st.error})` : ""}`);
  }
  bits.push(`батарея: ${(await isIgnoringBatteryOptimizations()) ? "без ограничений" : "оптимизируется"}`);
  const reasons = await lastExitReasons();
  if (reasons.length > 0) {
    const r = reasons[0];
    const when = new Date(r.when).toLocaleString();
    const why = EXIT_REASON[r.reason] ?? `код ${r.reason}`;
    bits.push(`прошлый выход: ${why}${r.description ? ` — ${r.description}` : ""} (${when})`);
  } else {
    bits.push("прошлый выход: система не сообщила");
  }
  return `[kill] ${bits.join(" · ")}`;
}
