/**
 * agentConfig.ts — конфиг агента (как Hermes config.yaml: agent/*, compression,
 * approvals, memory, delegation, curator).
 *
 * Всё в AsyncStorage, по умолчанию — как в Hermes. UI (Настройки → Агент)
 * читает/пишет через loadAgentConfig/saveAgentConfig.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

export type ApprovalsMode = "smart" | "manual" | "off";

/** Разрешение на категорию инструментов (Hermes: approvals по типам). */
export type PermissionMode = "allow" | "ask";
export type PermissionKind = "terminal" | "files" | "network";
export interface ToolPermissions {
  terminal: PermissionMode;
  files: PermissionMode;
  network: PermissionMode;
}

export interface AgentConfig {
  /** Лимит ходов агента (Hermes: agent.max_turns = 90). */
  maxTurns: number;
  /** Режим подтверждений (Hermes: approvals.mode). */
  approvalsMode: ApprovalsMode;
  /** Таймаут подтверждения, сек (Hermes: approvals.timeout). */
  approvalsTimeoutSec: number;
  /** Разрешения по типам инструментов: терминал / файлы / сеть. */
  permissions: ToolPermissions;
  /** Сжатие контекста (Hermes: compression.enabled/threshold). */
  compressionEnabled: boolean;
  compressionThreshold: number;
  /** Память (Hermes: memory.memory_enabled/user_profile_enabled). */
  memoryEnabled: boolean;
  userProfileEnabled: boolean;
  /** Делегирование (Hermes: delegation.max_concurrent_children). */
  maxConcurrentChildren: number;
  /** Куратор навыков (Hermes: curator.enabled). */
  curatorEnabled: boolean;
}

const KEY = "aso_agent_config";

/** Legacy-ключи SettingsScreen (Фаза 1: единый стор читает их, пока UI на них пишет). */
const LEGACY_KEYS = {
  maxTurns: "aso_agent_max_turns",
  approvals: "aso_approvals_mode",
  compression: "aso_compression",
  memoryEnabled: "aso_memory_enabled",
  delegationMax: "aso_delegation_max",
} as const;

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  maxTurns: 30,
  approvalsMode: "smart",
  approvalsTimeoutSec: 120,
  permissions: { terminal: "allow", files: "allow", network: "allow" },
  compressionEnabled: true,
  compressionThreshold: 0.5,
  memoryEnabled: true,
  userProfileEnabled: true,
  maxConcurrentChildren: 2,
  curatorEnabled: true,
};

const MODES: PermissionMode[] = ["allow", "ask"];
/** Старое «Запретить» мигрирует в «Спрашивать» (deny больше не режим UI). */
const LEGACY_MODES = ["allow", "ask", "deny"];

/** Старые конфиги не знают permissions; мусор из JSON не должен ломать гейт. */
function normalizePermissions(raw: unknown): ToolPermissions {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick = (k: PermissionKind): PermissionMode => {
    const v = src[k];
    if (v === "deny") return "ask";
    return MODES.includes(v as PermissionMode) ? (v as PermissionMode) : DEFAULT_AGENT_CONFIG.permissions[k];
  };
  return { terminal: pick("terminal"), files: pick("files"), network: pick("network") };
}

/** Очередь записей: read-modify-write одного ключа нельзя вести параллельно,
 *  иначе второй вызов перезапишет первый (например два быстрых тапа по чипам). */
let writeChain: Promise<unknown> = Promise.resolve();
function withAgentWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn, fn);
  writeChain = run.then(() => undefined, () => undefined);
  return run;
}

/** Строгая проверка прав для гейта: отсутствие ключа = дефолт, а сбой чтения
 *  или повреждённый JSON — ошибка, а не тихий fail-open в «всё разрешено». */
export async function loadPermissionsStrict(): Promise<ToolPermissions> {
  const raw = await AsyncStorage.getItem(KEY);
  if (raw === null) return { ...DEFAULT_AGENT_CONFIG.permissions };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("конфиг агента повреждён");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("конфиг агента повреждён");
  }
  const src = parsed as Record<string, unknown>;
  const p = src.permissions;
  if (p !== undefined) {
    if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("разрешения повреждены");
    for (const k of ["terminal", "files", "network"] as const) {
      if (k in (p as Record<string, unknown>) && !LEGACY_MODES.includes(String((p as Record<string, unknown>)[k]))) {
        throw new Error("разрешения повреждены");
      }
    }
  }
  return normalizePermissions(p);
}

async function mirrorLegacy(next: AgentConfig): Promise<void> {
  try {
    await Promise.all([
      AsyncStorage.setItem(LEGACY_KEYS.maxTurns, String(next.maxTurns)),
      AsyncStorage.setItem(LEGACY_KEYS.approvals, next.approvalsMode),
      AsyncStorage.setItem(LEGACY_KEYS.compression, next.compressionEnabled ? "1" : "0"),
      AsyncStorage.setItem(LEGACY_KEYS.memoryEnabled, next.memoryEnabled ? "1" : "0"),
      AsyncStorage.setItem(LEGACY_KEYS.delegationMax, String(next.maxConcurrentChildren)),
    ]);
  } catch {}
}

export async function loadAgentConfig(): Promise<AgentConfig> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const base = { ...DEFAULT_AGENT_CONFIG };
    if (raw) {
      try {
        Object.assign(base, JSON.parse(raw));
      } catch {}
    } else {
      // Фаза 1: JSON-конфига нет — подхватываем legacy-ключи UI (SettingsScreen пишет в них).
      try {
        const [mt, ap, co, me, dm] = await Promise.all([
          AsyncStorage.getItem(LEGACY_KEYS.maxTurns),
          AsyncStorage.getItem(LEGACY_KEYS.approvals),
          AsyncStorage.getItem(LEGACY_KEYS.compression),
          AsyncStorage.getItem(LEGACY_KEYS.memoryEnabled),
          AsyncStorage.getItem(LEGACY_KEYS.delegationMax),
        ]);
        if (mt !== null && !Number.isNaN(parseInt(mt, 10))) base.maxTurns = parseInt(mt, 10);
        if (ap === "smart" || ap === "manual" || ap === "off") base.approvalsMode = ap;
        if (co !== null) base.compressionEnabled = co !== "0";
        if (me !== null) base.memoryEnabled = me !== "0";
        if (dm !== null && !Number.isNaN(parseInt(dm, 10))) base.maxConcurrentChildren = parseInt(dm, 10);
      } catch {}
    }
    base.permissions = normalizePermissions(base.permissions);
    return base;
  } catch {
    return { ...DEFAULT_AGENT_CONFIG };
  }
}

export function saveAgentConfig(patch: Partial<AgentConfig>): Promise<AgentConfig> {
  return withAgentWrite(async () => {
    // Не перезаписываем повреждённые разрешения дефолтами allow при правке
    // несвязанной настройки: сначала строгая проверка, ошибка — наверх.
    await loadPermissionsStrict();
    const cur = await loadAgentConfig();
    const next: AgentConfig = { ...cur, ...patch };
    // clamp
    if (next.maxTurns < 1) next.maxTurns = 1;
    if (next.maxTurns > 500) next.maxTurns = 500;
    if (next.maxConcurrentChildren < 1) next.maxConcurrentChildren = 1;
    if (next.maxConcurrentChildren > 6) next.maxConcurrentChildren = 6;
    if (next.compressionThreshold < 0.1) next.compressionThreshold = 0.1;
    if (next.compressionThreshold > 0.95) next.compressionThreshold = 0.95;
    next.permissions = normalizePermissions(next.permissions);
    // Ошибка записи должна дойти до вызывающего кода (UI не показывает успех).
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
    // Фаза 1: зеркалим в legacy-ключи — UI, читающий их напрямую, видит то же.
    await mirrorLegacy(next);
    return next;
  });
}

/** Явный сброс повреждённых разрешений из UI. Это осознанное действие
 *  пользователя, поэтому дефолты (all allow) записываются под очередью;
 *  если повреждён весь JSON, конфиг целиком станет дефолтным. */
export function resetPermissions(): Promise<ToolPermissions> {
  return withAgentWrite(async () => {
    const cur = await loadAgentConfig();
    const next: AgentConfig = {
      ...cur,
      permissions: { ...DEFAULT_AGENT_CONFIG.permissions },
    };
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
    await mirrorLegacy(next);
    return next.permissions;
  });
}

/** Атомарно поменять ОДНУ категорию прав: читаем актуальный конфиг под
 *  очередью и сливаем только её. Ошибка записи пробрасывается, чтобы UI
 *  не показывал «сохранено» при реально несохранённом разрешении. */
export function updatePermission(kind: PermissionKind, mode: PermissionMode): Promise<ToolPermissions> {
  return withAgentWrite(async () => {
    // Строгая валидация: не перезаписываем повреждённый конфиг дефолтами.
    await loadPermissionsStrict();
    const cur = await loadAgentConfig();
    const next: AgentConfig = {
      ...cur,
      permissions: { ...cur.permissions, [kind]: mode },
    };
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
    await mirrorLegacy(next);
    return next.permissions;
  });
}

/** Миграция старого режима «Запретить» (deny) → «Спрашивать» (ask).
 *  Пишет конфиг один раз под очередью, чтобы deny не остался в хранилище. */
export async function migrateLegacyPermissions(): Promise<boolean> {
  return withAgentWrite(async () => {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return false;
    let parsed: any;
    try { parsed = JSON.parse(raw); } catch { return false; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const p = parsed.permissions;
    if (!p || typeof p !== "object") return false;
    const hadDeny = (["terminal", "files", "network"] as const).some((k) => p[k] === "deny");
    if (!hadDeny) return false;
    const next: AgentConfig = { ...DEFAULT_AGENT_CONFIG, ...parsed, permissions: normalizePermissions(p) };
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
    await mirrorLegacy(next);
    return true;
  });
}

/** Атомарно выставить режим сразу нескольким категориям (кнопка «всегда этот тип»). */
export function updatePermissions(kinds: PermissionKind[], mode: PermissionMode): Promise<ToolPermissions> {
  return withAgentWrite(async () => {
    await loadPermissionsStrict();
    const cur = await loadAgentConfig();
    const permissions = { ...cur.permissions };
    for (const k of kinds) permissions[k] = mode;
    const next: AgentConfig = { ...cur, permissions };
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
    await mirrorLegacy(next);
    return next.permissions;
  });
}
