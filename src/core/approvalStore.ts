/**
 * approvalStore.ts — зеркало очереди подтверждений в AsyncStorage, чтобы
 * ожидающий запрос пережил перезапуск как состояние сессии, а не исчез молча.
 *
 * Пока приложение живо, истина — очередь в approvals.ts. Каждое её изменение
 * пишется в aso_pending_approvals. На следующем старте снимок читается,
 * очищается и передаётся в closeInterruptedApprovals: ход закрывается с
 * понятной причиной (инструмент не выполнялся), авто-повтор не запускается.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getPendingApprovals, subscribeApprovals, type ApprovalRequest } from "./approvals";
import { cancelApprovalNotify, takeApprovalDecision } from "aso-runtime";
export { closeInterruptedApprovals } from "./approvalRecovery";
export type {
  ApprovalRecoveryResult,
  CronRecoveryResult,
  RecoverableMsg,
  RecoverableSession,
} from "./approvalRecovery";

const KEY = "aso_pending_approvals";
let started = false;
let lastSerialized = "";
let writeTail: Promise<void> = Promise.resolve();

/**
 * Прочитать снимок ожидавших запросов с прошлого запуска. НЕ удаляет его:
 * ключ снимается только после того, как восстановленные сессии сохранены
 * (clearStaleApprovals), иначе падение между чтением и записью теряло бы
 * причину закрытия хода. Повторное чтение безопасно — заметка идемпотентна.
 */
export async function takeStaleApprovals(): Promise<ApprovalRequest[]> {
  let raw: string | null = null;
  try {
    raw = await AsyncStorage.getItem(KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as ApprovalRequest[];
    if (!Array.isArray(arr)) return [];
    const list = arr.filter(
      (r) =>
        r &&
        typeof r.id === "string" &&
        typeof r.sessionId === "string" &&
        typeof r.toolName === "string",
    );
    for (const r of list) {
      // Старое уведомление после рестарта неактуально; нажатие кнопки до
      // запуска JS вычитываем, чтобы SharedPreferences не копился.
      try { cancelApprovalNotify(r.id); } catch {}
      try { takeApprovalDecision(r.id); } catch {}
    }
    return list;
  } catch {
    return [];
  }
}

/** Снять снимок после того, как восстановление применено и сохранено. */
export async function clearStaleApprovals(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {}
}

/**
 * После восстановления начинаем зеркалировать очередь в AsyncStorage.
 * Вызывать ПОСЛЕ takeStaleApprovals(), иначе пустая очередь перетрёт снимок.
 */
export function startApprovalPersistence(): void {
  if (started) return;
  started = true;
  const write = () => {
    let serialized = "[]";
    try {
      serialized = JSON.stringify(getPendingApprovals());
    } catch {
      return;
    }
    if (serialized === lastSerialized) return;
    lastSerialized = serialized;
    writeTail = writeTail
      .then(() => AsyncStorage.setItem(KEY, serialized))
      .catch(() => {});
  };
  subscribeApprovals(write);
  write();
}

/** Для тестов/диагностики: очистить ключ (не трогая живую очередь). */
export async function clearPersistedApprovals(): Promise<void> {
  lastSerialized = "";
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {}
}
