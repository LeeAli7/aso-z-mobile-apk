/**
 * agentNotify.ts — системные уведомления о результате работы агента.
 *
 * Задача: человек свернул Aso и ушёл. Когда агент закончил (или упал), должно
 * прийти уведомление, а не «тишина до открытия приложения».
 *
 * Правила:
 *  - в открытом приложении не уведомляем: ответ и так на экране, баннер ошибки
 *    и так всплывает — второе уведомление только мешает;
 *  - отмена пользователем — не уведомляем (это не «готово» и не «сбой»);
 *  - заголовок короткий, тело — имя сессии и начало ответа, без id моделей;
 *  - разрешение POST_NOTIFICATIONS спрашиваем один раз, молча, при первом
 *    реальном уведомлении (Android 13+).
 *
 * На web/iOS и на APK без нативного метода — тихий no-op (canNotify()).
 */
import { AppState, PermissionsAndroid, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { canNotify, cancelResultNotify, notifyResult } from "aso-runtime";
import { t, type Lang } from "../i18n";
import { trace } from "./trace";

const KEY_ENABLED = "aso_notify_done";
const TAG_DONE = "aso_done";
const TAG_FAIL = "aso_fail";

let permissionPromise: Promise<boolean> | null = null;

/** Включены ли уведомления (по умолчанию — да). */
export async function notifyEnabled(): Promise<boolean> {
  try {
    const v = await AsyncStorage.getItem(KEY_ENABLED);
    return v === null ? true : v === "1";
  } catch {
    return true;
  }
}

export async function setNotifyEnabled(on: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_ENABLED, on ? "1" : "0");
    if (!on) {
      cancelResultNotify(TAG_DONE);
      cancelResultNotify(TAG_FAIL);
    }
  } catch {
    /* не критично */
  }
}

/** Разрешение на уведомления (Android 13+). Возвращает true, если можно слать.
 *  Параллельные вызовы ждут один и тот же запрос, а не получают true до ответа. */
export function ensureNotifyPermission(): Promise<boolean> {
  if (!permissionPromise) {
    permissionPromise = askNotifyPermission().then((ok) => {
      // Отказ не кэшируем навсегда: иначе после включения уведомлений
      // в системных настройках пришлось бы перезапускать приложение.
      if (!ok) permissionPromise = null;
      return ok;
    });
  }
  return permissionPromise;
}

async function askNotifyPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  if (!canNotify()) {
    trace("app", "уведомления: в этой сборке APK нет нативного метода notify — нужна пересборка");
    return false;
  }
  try {
    if (Platform.Version < 33) return true;
    const perm = (PermissionsAndroid.PERMISSIONS as any).POST_NOTIFICATIONS as string;
    const granted = await PermissionsAndroid.check(perm as any);
    if (granted) return true;
    const res = await PermissionsAndroid.request(perm as any);
    return res === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/** Приложение сейчас на экране? Тогда уведомление не нужно. */
function inForeground(): boolean {
  try {
    return AppState.currentState === "active";
  } catch {
    return true;
  }
}

function cut(s: string, n: number): string {
  const one = String(s ?? "").replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1).trimEnd()}…` : one;
}

/** Markdown → строка для шторки: жирный оставляем (**…**), остальное срезаем. */
export function plainForNotify(s: string): string {
  return String(s ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}[-*+]\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .trim();
}

/** Ход закончился успешно. */
export async function notifyTurnDone(opts: {
  sessionName?: string;
  text?: string;
  durationMs?: number;
  lang: Lang;
}): Promise<void> {
  if (inForeground()) return;
  if (!(await notifyEnabled())) return;
  if (!(await ensureNotifyPermission())) return;
  const title = t(opts.lang, "notify_done_title");
  const name = cut(opts.sessionName || t(opts.lang, "notify_session_fallback"), 28);
  const body = opts.text?.trim()
    ? `${name} — ${cut(plainForNotify(opts.text), 220)}`
    : `${name} — ${t(opts.lang, "notify_done_body")}`;
  notifyResult(title, body, TAG_DONE);
}

/** Ход упал: ошибка провайдера, сети, инструмента — с причиной. */
export async function notifyTurnFailed(opts: {
  sessionName?: string;
  reason?: string;
  lang: Lang;
}): Promise<void> {
  if (inForeground()) return;
  if (!(await notifyEnabled())) return;
  if (!(await ensureNotifyPermission())) return;
  const title = t(opts.lang, "notify_fail_title");
  const name = cut(opts.sessionName || t(opts.lang, "notify_session_fallback"), 28);
  const reason = cut(plainForNotify(opts.reason || t(opts.lang, "notify_fail_body")), 200);
  notifyResult(title, `${name} — ${reason}`, TAG_FAIL);
}

/** Человек открыл чат — снимаем «готово/сбой» из шторки. */
export function clearTurnNotifications(): void {
  cancelResultNotify(TAG_DONE);
  cancelResultNotify(TAG_FAIL);
}
