/**
 * Настройки — корень-список из 8 отделов-подокон (никаких простыней).
 *
 * Отделы: Аккаунт / Агент / Внешний вид / Голос / Память /
 * Безопасность / Данные / О приложении.
 * Делегация — подраздел «Агент».
 * Корень — только список со стрелками и значками (Dept),
 * внутри каждого — свои контролы.
 *
 * Пресеты агента — локальный стор (AsyncStorage).
 * NATIVE OWNER (Арес): движок agent-config (max_turns, approvals,
 * compression, STT/TTS, memory, security, delegation, toolsets) —
 * заменить PREFS/loadPrefs/savePref на вызовы движка, UI не менять.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import { AppIcon } from "../design-system/components/AppIcon";
import { DeptRow, DeptDivider, DeptBack, DeptDef } from "../components/Dept";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { useApp } from "../store/AppStore";
import { useIsTablet } from "../layout/useIsTablet";
import { fonts } from "../theme/tokens";
import Toggle from "../design-system/components/Toggle";
import { TextField, PrimaryButton } from "../components/ui";
import { requestSync, pollSync, fetchProfile } from "../core/sync";
import { saveAgentConfig, resetPermissions, loadPermissionsStrict, updatePermission, type PermissionKind, type PermissionMode, type ToolPermissions } from "../core/agentConfig";
import { saveVoiceConfig, loadVoiceConfig, VoiceConfig } from "../core/voice";
import { listTtsVoices, logAvailableVoices, speakText, ttsAvailable, TtsVoice } from "../core/tts";
import { DEFAULT_SECURITY_CONFIG, loadSecurity, saveSecurity, SecurityConfig } from "../core/security";
import { exportBackupToFile, importBackupFromFile, wipeAllData } from "../core/backup";
import * as Clipboard from "expo-clipboard";
import { dumpTrace } from "../core/trace";
import { notifyEnabled, setNotifyEnabled, ensureNotifyPermission } from "../core/agentNotify";
import { listSkills, viewSkill, saveSkill, deleteSkill } from "../core/skills";
import {
  clearMemory,
  memoryEditorState,
  addMemoryEntry,
  updateMemoryEntry,
  removeMemoryEntry,
  type MemoryEntry,
  type MemoryTarget,
  type MemoryUsage,
} from "../core/memory";
import { listToolsets, setToolsetEnabled, resetToolsetOverrides } from "../core/toolsets";
import {
  loadSearchConfig,
  saveSearchConfig,
  loadSearchKeysStrict,
  saveSearchKey,
  deleteSearchKey,
  testSearchProviders,
  describeSearchAttempt,
  normalizeSearchConfig,
  SEARCH_PROVIDERS,
  SEARCH_AVAILABLE,
  DEFAULT_SEARCH_ORDER,
  type SearchConfig,
  type SearchKeys,
  type SearchProviderId,
  type SearchAttempt,
} from "../core/webSearch";
import { runCurator } from "../core/selfImprove";
import { confirmDangerous } from "../core/confirm";
import { config, setApiBase } from "../core/env";
import { showToast } from "../design-system/components/Toast";
import { Button } from "../design-system/components/Button";
import { Chip } from "../design-system/components/Chip";
import { IconButton } from "../design-system/components/IconButton";

// ── Пресеты агента (UI Hermes-паритета, локальный стор).
// NATIVE OWNER (Арес): движок agent-config — заменить на вызовы движка.
const PREFS = {
  approvals: "aso_approvals_mode",
  compression: "aso_compression",
  memoryEnabled: "aso_memory_enabled",
  redactSecrets: "aso_redact_secrets",
  delegationMax: "aso_delegation_max",
};
const PREF_DEFAULTS = {
  approvals: "smart",
  compression: "1",
  memoryEnabled: "1",
  redactSecrets: "1",
  delegationMax: "2",
};
// версия берётся из сборки, а не захардкожена (в app.json было 1.5.3 при тексте 1.5.0)
const APP_VERSION: string = (() => {
  try {
    const c = require("expo-constants");
    const v = c?.default?.expoConfig?.version || c?.expoConfig?.version;
    return typeof v === "string" && v ? v : "1.5.3";
  } catch {
    return "1.5.3";
  }
})();

async function loadPrefs(): Promise<Record<string, string>> {
  const out: Record<string, string> = { ...PREF_DEFAULTS };
  try {
    for (const name of Object.keys(PREFS)) {
      const v = await AsyncStorage.getItem((PREFS as any)[name]);
      if (v !== null && v !== undefined) out[name] = v;
    }
  } catch {}
  return out;
}
async function savePref(name: string, value: string) {
  try { await AsyncStorage.setItem((PREFS as any)[name], value); } catch {}
}

type DeptKey = "account" | "agent" | "appearance" | "voice" | "memory" | "security" | "data" | "about";

export function SettingsScreen({ navigation, route }: { navigation: any; route?: any }) {
  const { state, theme, dispatch, t } = useApp();
  const insets = useSafeAreaInsets();
  const isTablet = useIsTablet();

  const [dept, setDept] = useState<DeptKey | null>(null);
  // Переход по ссылке из хаба «Агенты»: сразу открыть нужный отдел.
  const linkDept = route?.params?.dept as DeptKey | undefined;
  const linkTs = route?.params?.ts;
  useEffect(() => {
    if (linkDept && ["account", "agent", "appearance", "voice", "memory", "security", "data", "about"].includes(linkDept)) {
      setDept(linkDept);
    }
  }, [linkDept, linkTs]);
  // Уведомления о результате работы агента (тумблер в отделе «Агент»).
  const [notifyOn, setNotifyOn] = useState(true);
  useEffect(() => { void notifyEnabled().then(setNotifyOn); }, []);
  const [username, setUsername] = useState("");
  const [server, setServer] = useState(config.apiBase);
  const [status, setStatus] = useState(state.syncStatus);
  const [syncing, setSyncing] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const isSynced = !!state.token && !!state.profile;

  const doSync = useCallback(async () => {
    const uname = username.trim().replace(/^@/, "");
    if (!uname) return;
    // сброс предыдущего опроса (гонки при повторной отправке)
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    setSyncing(true);
    setStatus("pending");
    dispatch({ type: "SET_SYNC", status: "pending", syncing: true });
    try {
      await requestSync(uname, state.deviceId);
      // таймаут ожидания подтверждения: 120 секунд
      const deadline = Date.now() + 120_000;
      pollRef.current = setInterval(async () => {
        if (Date.now() > deadline) {
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = null;
          dispatch({ type: "SET_SYNC", status: "error", syncing: false });
          setStatus("error");
          setSyncing(false);
          showToast("err", "Время ожидания истекло. Подтверди запрос в боте и попробуй снова.");
          return;
        }
        try {
          const res = await pollSync(state.deviceId);
          if (res.status === "approved" && res.token) {
            if (pollRef.current) clearInterval(pollRef.current);
            pollRef.current = null;
            dispatch({ type: "SET_TOKEN", token: res.token });
            dispatch({ type: "SET_SYNC", status: "done", syncing: false });
            const profile = await fetchProfile(res.token);
            dispatch({
              type: "SET_PROFILE",
              profile: {
                username: profile.username ?? uname,
                telegramId: profile.telegram_id ?? null,
                premium: !!profile.premium,
                quotaUsed: profile.quota?.used ?? 0,
                quotaLimit: profile.quota?.limit ?? 0,
              },
            });
            setStatus("done");
            setSyncing(false);
            showToast("ok", "Аккаунт синхронизирован");
          } else if (res.status === "denied") {
            if (pollRef.current) clearInterval(pollRef.current);
            pollRef.current = null;
            dispatch({ type: "SET_SYNC", status: "error", syncing: false });
            setStatus("error");
            setSyncing(false);
            showToast("err", "Запрос отклонён в боте");
          }
        } catch {}
      }, 3000);
    } catch (e: any) {
      dispatch({ type: "SET_SYNC", status: "error", syncing: false });
      setStatus("error");
      setSyncing(false);
      showToast("err", String(e?.message || e));
    }
  }, [username, state.deviceId, dispatch, t]);

  const cancelSync = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    dispatch({ type: "SET_SYNC", status: "idle", syncing: false });
    setStatus("idle");
    setSyncing(false);
  }, [dispatch]);

  useEffect(() => {
    // если уже есть токен — подтянуть профиль
    if (state.token && !state.profile) {
      fetchProfile(state.token)
        .then((p) => dispatch({ type: "SET_PROFILE", profile: {
          username: p.username, telegramId: p.telegram_id, premium: !!p.premium,
          quotaUsed: p.quota?.used ?? 0, quotaLimit: p.quota?.limit ?? 0,
        }}))
        .catch(() => {});
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [state.token, state.profile, dispatch]);

  // Пресеты агента (локальный стор до движка agent-config).
  const [prefs, setPrefs] = useState<Record<string, string>>(PREF_DEFAULTS);
  useEffect(() => { void loadPrefs().then(setPrefs); }, []);

  // ── Голос: TTS-конфиг из core/voice (один источник с кнопкой у ответа).
  const [voiceCfg, setVoiceCfg] = useState<VoiceConfig | null>(null);
  const [voices, setVoices] = useState<TtsVoice[]>([]);

  const refreshVoice = useCallback(async () => {
    const vc = await loadVoiceConfig();
    setVoiceCfg(vc);
    setVoices(await listTtsVoices(vc.ttsLang.slice(0, 2)));
  }, []);

  useEffect(() => { void refreshVoice(); }, [refreshVoice]);

  // Диагностика: при открытии отдела «Голос» вывести полный сырой список
  // getAvailableVoicesAsync(), до фильтра по языку.
  useEffect(() => {
    if (dept === "voice") void logAvailableVoices();
  }, [dept]);

  const patchVoice = useCallback(async (patch: Partial<VoiceConfig>) => {
    const next = await saveVoiceConfig(patch);
    setVoiceCfg(next);
    if (patch.ttsLang) setVoices(await listTtsVoices(next.ttsLang.slice(0, 2)));
  }, []);

  // ── Память и навыки: переехали из отдельного AgentSettings.
  const [mem, setMem] = useState<{ user: MemoryEntry[]; memory: MemoryEntry[] }>({ user: [], memory: [] });
  const [memUse, setMemUse] = useState<{ user: MemoryUsage; memory: MemoryUsage }>({
    user: { used: 0, limit: 4000, count: 0 },
    memory: { used: 0, limit: 8000, count: 0 },
  });
  const [memLoaded, setMemLoaded] = useState(false);
  const [memFailed, setMemFailed] = useState(false);
  const [memBusy, setMemBusy] = useState(false);
  const memBusyRef = useRef(false);
  // Редактор: id=null — новая запись. Одна форма на оба хранилища.
  const [memEdit, setMemEdit] = useState<{ target: MemoryTarget; id: string | null; text: string } | null>(null);
  const [skills, setSkills] = useState<{ name: string; description: string }[]>([]);
  const [skillBody, setSkillBody] = useState<string | null>(null);
  const [skillDraft, setSkillDraft] = useState({ name: "", description: "", body: "" });
  const [toolsets, setToolsets] = useState<{ name: string; description: string; enabled: boolean; tools: string[] }[]>([]);
  const [toolsetsLoaded, setToolsetsLoaded] = useState(false);
  const [toolsetsFailed, setToolsetsFailed] = useState(false);
  const [toolsetsBusy, setToolsetsBusy] = useState(false);
  const toolsetBusyRef = useRef(false);
  // Поиск в интернете: порядок/включение провайдеров + ключи Brave/Tavily.
  const [searchCfg, setSearchCfg] = useState<SearchConfig>(() => normalizeSearchConfig({ order: DEFAULT_SEARCH_ORDER }));
  const [searchCfgLoaded, setSearchCfgLoaded] = useState(false);
  const [searchKeys, setSearchKeys] = useState<SearchKeys>({});
  const [searchKeysFailed, setSearchKeysFailed] = useState(false);
  const [searchKeyDrafts, setSearchKeyDrafts] = useState<{ brave: string; tavily: string }>({ brave: "", tavily: "" });
  const [searchBusy, setSearchBusy] = useState(false);
  const searchBusyRef = useRef(false);
  const [searchProbe, setSearchProbe] = useState<SearchAttempt[] | null>(null);
  const [searchProbeAt, setSearchProbeAt] = useState("");
  const [searchProbeCurrent, setSearchProbeCurrent] = useState<string | null>(null);
  const [perms, setPerms] = useState<ToolPermissions>({ terminal: "allow", files: "allow", network: "allow" });
  const [permsLoaded, setPermsLoaded] = useState(false);
  const [permsFailed, setPermsFailed] = useState(false);
  const [permBusy, setPermBusy] = useState(false);
  const permBusyRef = useRef(false);

  const refreshMemory = useCallback(async () => {
    try {
      const snap = await memoryEditorState();
      setMem({ user: snap.user, memory: snap.memory });
      setMemUse(snap.use);
      setMemFailed(false);
    } catch {
      setMemFailed(true);
    } finally {
      setMemLoaded(true);
    }
  }, []);

  const refreshAgent = useCallback(async () => {
    const memTask = refreshMemory();
    const [skillsRes, tsRes, permRes, searchCfgRes, searchKeysRes] = await Promise.allSettled([
      listSkills(),
      listToolsets(),
      loadPermissionsStrict(),
      loadSearchConfig(),
      loadSearchKeysStrict(),
    ]);
    if (searchCfgRes.status === "fulfilled") setSearchCfg(searchCfgRes.value);
    if (searchKeysRes.status === "fulfilled") {
      setSearchKeys(searchKeysRes.value);
      setSearchKeysFailed(false);
    } else {
      setSearchKeys({});
      setSearchKeysFailed(true);
    }
    setSearchCfgLoaded(true);
    if (skillsRes.status === "fulfilled") setSkills(skillsRes.value);
    if (tsRes.status === "fulfilled") {
      setToolsets(tsRes.value);
      setToolsetsFailed(false);
    } else {
      setToolsetsFailed(true);
    }
    if (permRes.status === "fulfilled") {
      setPerms(permRes.value);
      setPermsFailed(false);
    } else {
      setPermsFailed(true);
    }
    setToolsetsLoaded(true);
    setPermsLoaded(true);
    await memTask;
  }, [refreshMemory]);

  useFocusEffect(
    useCallback(() => {
      void refreshAgent();
    }, [refreshAgent]),
  );

  const handleClearMemory = useCallback(() => {
    confirmDangerous(
      "Очистить память",
      "Удалить все факты о пользователе и заметки агента?",
      async () => {
        if (memBusyRef.current) return;
        memBusyRef.current = true;
        setMemBusy(true);
        try {
          await clearMemory();
          setMemEdit(null);
          await refreshMemory();
          showToast("ok", "Память очищена");
        } catch {
          showToast("err", "Не удалось очистить память");
        } finally {
          memBusyRef.current = false;
          setMemBusy(false);
        }
      },
      "Очистить",
    );
  }, [refreshMemory]);

  const saveMemEdit = useCallback(async () => {
    if (!memEdit || memBusyRef.current) return;
    const text = memEdit.text.trim();
    if (!text) {
      showToast("err", "Запись пустая");
      return;
    }
    memBusyRef.current = true;
    setMemBusy(true);
    try {
      const err = memEdit.id
        ? await updateMemoryEntry(memEdit.target, memEdit.id, text)
        : await addMemoryEntry(memEdit.target, text);
      if (err) {
        showToast("err", err.slice(0, 140));
        return;
      }
      setMemEdit(null);
      await refreshMemory();
      showToast("ok", "Сохранено");
    } catch {
      showToast("err", "Не удалось сохранить запись");
    } finally {
      memBusyRef.current = false;
      setMemBusy(false);
    }
  }, [memEdit, refreshMemory]);

  const deleteMemEntry = useCallback(
    (target: MemoryTarget, id: string) => {
      confirmDangerous("Удалить запись?", "Она исчезнет из памяти агента безвозвратно.", async () => {
        if (memBusyRef.current) return;
        memBusyRef.current = true;
        setMemBusy(true);
        try {
          const err = await removeMemoryEntry(target, id);
          if (err) {
            showToast("err", err.slice(0, 140));
            return;
          }
          if (memEdit?.id === id) setMemEdit(null);
          await refreshMemory();
          showToast("ok", "Удалено");
        } catch {
          showToast("err", "Не удалось удалить запись");
        } finally {
          memBusyRef.current = false;
          setMemBusy(false);
        }
      });
    },
    [memEdit, refreshMemory],
  );

  const setPermission = useCallback(async (kind: PermissionKind, mode: PermissionMode) => {
    if (permBusyRef.current || perms[kind] === mode) return;
    permBusyRef.current = true;
    setPermBusy(true);
    try {
      const next = await updatePermission(kind, mode);
      setPerms(next);
      setPermsFailed(false);
      showToast("ok", "Разрешение сохранено");
    } catch {
      showToast("err", "Разрешение не сохранено");
    } finally {
      permBusyRef.current = false;
      setPermBusy(false);
    }
  }, [perms]);

  const toggleToolset = useCallback(async (name: string, enabled: boolean) => {
    if (toolsetBusyRef.current) return;
    toolsetBusyRef.current = true;
    setToolsetsBusy(true);
    try {
      await setToolsetEnabled(name, enabled);
      setToolsets((prev) => prev.map((x) => (x.name === name ? { ...x, enabled } : x)));
    } catch {
      showToast("err", "Не удалось сохранить тулсет");
    } finally {
      toolsetBusyRef.current = false;
      setToolsetsBusy(false);
    }
  }, []);

  // Восстановление из повреждённого хранилища: без этих действий экран
  // ошибки становился тупиком (тумблеры и чипы не могут записать конфиг).
  const handleResetPermissions = useCallback(() => {
    confirmDangerous(
      "Сбросить настройки агента?",
      "Повреждённый конфиг будет заменён стандартным; разрешения инструментов станут «Разрешить» для терминала, файлов и сети.",
      async () => {
        if (permBusyRef.current) return;
        permBusyRef.current = true;
        setPermBusy(true);
        try {
          await resetPermissions();
          await refreshAgent();
          showToast("ok", "Настройки агента сброшены");
        } catch {
          showToast("err", "Не удалось сбросить настройки агента");
        } finally {
          permBusyRef.current = false;
          setPermBusy(false);
        }
      },
      "Сбросить",
    );
  }, [refreshAgent]);

  const handleResetToolsets = useCallback(async () => {
    if (toolsetBusyRef.current) return;
    toolsetBusyRef.current = true;
    setToolsetsBusy(true);
    try {
      await resetToolsetOverrides();
      await refreshAgent();
      showToast("ok", "Настройки тулсетов сброшены");
    } catch {
      showToast("err", "Не удалось сбросить настройки тулсетов");
    } finally {
      toolsetBusyRef.current = false;
      setToolsetsBusy(false);
    }
  }, [refreshAgent]);

  const persistSearchConfig = useCallback(
    async (next: SearchConfig) => {
      if (searchBusyRef.current) return;
      searchBusyRef.current = true;
      setSearchBusy(true);
      try {
        const saved = await saveSearchConfig(next);
        setSearchCfg(saved);
        // Порядок/включение изменились — прошлая проверка уже неактуальна.
        setSearchProbe(null);
        setSearchProbeAt("");
      } catch {
        showToast("err", "Настройка поиска не сохранена");
      } finally {
        searchBusyRef.current = false;
        setSearchBusy(false);
      }
    },
    [],
  );

  const toggleSearchProvider = useCallback(
    (id: SearchProviderId, enabled: boolean) => {
      const disabled = enabled
        ? searchCfg.disabled.filter((x) => x !== id)
        : [...new Set([...searchCfg.disabled, id])];
      void persistSearchConfig({ ...searchCfg, disabled });
    },
    [searchCfg, persistSearchConfig],
  );

  const moveSearchProvider = useCallback(
    (id: SearchProviderId, dir: -1 | 1) => {
      const order = [...searchCfg.order];
      const i = order.indexOf(id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j], order[i]];
      void persistSearchConfig({ ...searchCfg, order });
    },
    [searchCfg, persistSearchConfig],
  );

  const saveProviderKey = useCallback(
    async (id: "brave" | "tavily") => {
      if (searchBusyRef.current) return;
      if (!SEARCH_AVAILABLE) {
        showToast("info", "Ключи поиска доступны только в приложении на телефоне");
        return;
      }
      const draft = searchKeyDrafts[id].trim();
      if (!draft) {
        showToast("info", "Вставь API-ключ в поле выше");
        return;
      }
      searchBusyRef.current = true;
      setSearchBusy(true);
      try {
        const keys = await saveSearchKey(id, draft);
        setSearchKeys(keys);
        setSearchKeysFailed(false);
        setSearchKeyDrafts((p) => ({ ...p, [id]: "" }));
        setSearchProbe(null);
        setSearchProbeAt("");
        showToast("ok", "Ключ сохранён в приватном хранилище");
      } catch {
        showToast("err", "Не удалось сохранить данные: приватное хранилище недоступно");
      } finally {
        searchBusyRef.current = false;
        setSearchBusy(false);
      }
    },
    [searchKeyDrafts],
  );

  const removeProviderKey = useCallback(async (id: "brave" | "tavily") => {
    if (searchBusyRef.current) return;
    searchBusyRef.current = true;
    setSearchBusy(true);
    try {
      const keys = await deleteSearchKey(id);
      setSearchKeys(keys);
      setSearchKeysFailed(false);
      setSearchProbe(null);
      setSearchProbeAt("");
      showToast("ok", "Ключ удалён из приватного хранилища");
    } catch {
      showToast("err", "Не удалось удалить данные из приватного хранилища");
    } finally {
      searchBusyRef.current = false;
      setSearchBusy(false);
    }
  }, []);

  const runSearchProbe = useCallback(async () => {
    if (searchBusyRef.current) return;
    searchBusyRef.current = true;
    setSearchBusy(true);
    setSearchProbe([]);
    setSearchProbeAt("");
    setSearchProbeCurrent(null);
    try {
      const attempts = await testSearchProviders("новости сегодня", searchCfg, undefined, {
        onStart: (a) => setSearchProbeCurrent(a.name),
        onAttempt: (a) => setSearchProbe((prev) => [...(prev ?? []), a]),
      });
      setSearchProbe(attempts);
      setSearchProbeAt(new Date().toLocaleTimeString("ru-RU"));
    } catch {
      setSearchProbe(null);
      showToast("err", "Не удалось проверить поиск");
    } finally {
      setSearchProbeCurrent(null);
      searchBusyRef.current = false;
      setSearchBusy(false);
    }
  }, [searchCfg]);

  const renderMemorySection = (target: MemoryTarget, title: string, hint: string) => {
    const entries = mem[target];
    const use = memUse[target];
    const editing = memEdit?.target === target;
    return (
      <View style={{ padding: 14, backgroundColor: theme.surface }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", marginBottom: 2 }}>
          <Text style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>{title}</Text>
          <Text style={{ color: use.used > use.limit ? theme.danger : theme.dim, fontSize: 11, fontFamily: fonts.mono }}>
            {!memLoaded ? "…" : memFailed ? "—" : `${use.used}/${use.limit} · ${use.count}`}
          </Text>
        </View>
        <Text style={{ color: theme.dim, fontSize: 11.5, lineHeight: 17, marginBottom: 8 }}>{hint}</Text>
        {!memLoaded ? (
          <Text style={{ color: theme.mute, fontSize: 12.5, marginBottom: 6 }}>Загрузка…</Text>
        ) : memFailed ? (
          <Text style={{ color: theme.danger, fontSize: 12.5, lineHeight: 18, marginBottom: 6 }}>
            Не удалось прочитать память — хранилище недоступно или данные повреждены.
          </Text>
        ) : (
          <>
            {entries.length === 0 ? (
              <Text style={{ color: theme.mute, fontSize: 12.5, marginBottom: 6 }}>Пусто.</Text>
            ) : (
              entries.map((e) => (
                <Pressable
                  key={e.id}
                  disabled={memBusy}
                  onPress={() => {
                    if (memBusyRef.current) return;
                    setMemEdit({ target, id: e.id, text: e.text });
                  }}
                  accessibilityRole="button"
                  accessibilityHint="Нажми, чтобы изменить запись"
                  android_ripple={{ color: theme.ripple }}
                  style={({ pressed }) => ({
                    paddingVertical: 8,
                    paddingHorizontal: 10,
                    minHeight: 44,
                    marginBottom: 4,
                    borderRadius: 10,
                    backgroundColor: memEdit?.id === e.id ? theme.surface2 : "transparent",
                    opacity: pressed ? 0.8 : 1,
                  })}
                >
                  <Text style={{ color: theme.text, fontSize: 12.5, lineHeight: 18 }} numberOfLines={4}>
                    {e.text}
                  </Text>
                </Pressable>
              ))
            )}
            {editing ? (
              <View style={{ marginTop: 6 }}>
                <TextInput
                  value={memEdit.text}
                  onChangeText={(v) => setMemEdit({ ...memEdit, text: v })}
                  placeholder={target === "user" ? "факт о пользователе" : "заметка или конвенция"}
                  placeholderTextColor={theme.mute}
                  editable={!memBusy}
                  multiline
                  autoFocus
                  style={[inputStyle(theme), { minHeight: 74, textAlignVertical: "top" }]}
                />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                  <Button title="Сохранить" variant="primary" loading={memBusy} onPress={() => void saveMemEdit()} />
                  {memEdit.id && (
                    <Button
                      title="Удалить"
                      variant="danger"
                      disabled={memBusy}
                      onPress={() => deleteMemEntry(target, memEdit.id!)}
                    />
                  )}
                  <Button title="Отмена" variant="ghost" disabled={memBusy} onPress={() => setMemEdit(null)} />
                </View>
              </View>
            ) : (
              <Button
                title="Добавить запись"
                variant="ghost"
                disabled={memBusy}
                onPress={() => setMemEdit({ target, id: null, text: "" })}
              />
            )}
          </>
        )}
      </View>
    );
  };

  const handleSaveSkill = useCallback(async () => {
    if (!skillDraft.name.trim() || !skillDraft.body.trim()) {
      showToast("err", "Заполни имя и тело навыка");
      return;
    }
    const msg = await saveSkill(
      skillDraft.name.trim().toLowerCase().replace(/\s+/g, "_"),
      skillDraft.description.trim(),
      skillDraft.body.trim(),
    );
    showToast(msg.startsWith("Навык") ? "ok" : "err", msg.slice(0, 120));
    setSkillDraft({ name: "", description: "", body: "" });
    setSkillBody(null);
    await refreshAgent();
  }, [skillDraft, refreshAgent]);

  const handleDeleteSkill = useCallback(
    async (name: string) => {
      confirmDangerous("Удалить навык?", `«${name}» будет удалён безвозвратно.`, async () => {
        const msg = await deleteSkill(name);
        showToast(msg.startsWith("Навык") ? "ok" : "err", msg.slice(0, 120));
        setSkillBody(null);
        await refreshAgent();
      });
    },
    [refreshAgent],
  );

  // безопасность читается из единого стора, а не из одного legacy-флага
  const [security, setSecurityState] = useState(DEFAULT_SECURITY_CONFIG);
  const [blocklistText, setBlocklistText] = useState("");
  useEffect(() => {
    void loadSecurity().then((sec) => {
      setSecurityState(sec);
      setBlocklistText(sec.websiteBlocklist.join("\n"));
    });
  }, []);
  const setSecurity = useCallback(async (patch: Partial<SecurityConfig>) => {
    const next = await saveSecurity(patch);
    setSecurityState(next);
    if (patch.websiteBlocklist) setBlocklistText(next.websiteBlocklist.join("\n"));
  }, []);
  const setPref = useCallback((name: string, value: string) => {
    setPrefs((p) => ({ ...p, [name]: value }));
    void savePref(name, value);
    // единый стор агента: зеркалим в agentConfig, иначе значение живёт
    // только в legacy-ключе, а движок читает JSON и переключатель «не работает»
    const save = (patch: Parameters<typeof saveAgentConfig>[0]) => {
      void saveAgentConfig(patch).catch(() => {
        showToast("err", "Настройка не сохранена: конфиг агента повреждён или хранилище недоступно");
      });
    };
    if (name === "approvals") save({ approvalsMode: value as any });
    else if (name === "compression") save({ compressionEnabled: value !== "0" });
    else if (name === "memoryEnabled") save({ memoryEnabled: value !== "0" });
    else if (name === "delegationMax") save({ maxConcurrentChildren: parseInt(value, 10) || 2 });
    else if (name === "redactSecrets") void saveSecurity({ redactSecrets: value === "1" });
  }, []);

  const logout = useCallback(() => {
    Alert.alert(t("settings_title"), "Выйти из аккаунта?", [
      { text: t("cancel"), style: "cancel" },
      {
        text: t("delete"), style: "destructive",
        onPress: async () => {
          dispatch({ type: "SET_TOKEN", token: null });
          dispatch({ type: "SET_PROFILE", profile: null });
          dispatch({ type: "SET_SYNC", status: "idle", syncing: false });
          setStatus("idle");
          // раньше токен оставался в хранилище и после перезапуска логин возвращался
          try {
            await AsyncStorage.removeItem("aso_token");
            await AsyncStorage.removeItem("aso_profile");
          } catch {
            /* хранилище недоступно — не критично */
          }
          showToast("ok", "Вы вышли из аккаунта");
        },
      },
    ]);
  }, [dispatch, t]);

  const exportData = useCallback(async () => {
    const res = await exportBackupToFile();
    if (res.ok) showToast("ok", res.message);
    else showToast("err", res.message);
  }, []);

  const importData = useCallback(async () => {
    const res = await importBackupFromFile();
    if (!res.ok) {
      showToast("err", res.message);
      return;
    }
    // Раньше здесь был reload только для web: на Android состояние оставалось
    // старым, а debounce-сейв AppStore через 400 мс перезаписывал импорт.
    // Теперь перечитываем сессии из хранилища и кладём в стор сразу.
    try {
      const { loadSessions } = await import("../core/sessions");
      const sessions = await loadSessions();
      dispatch({ type: "SET_SESSIONS", sessions: sessions as any });
      const activeId = await AsyncStorage.getItem("aso_active");
      // В файле мог быть пустой/чужой активный id — тогда чат открывался
      // пустым при живых сессиях. Проверяем, как при первом запуске.
      const ok = sessions.some((s: any) => s?.id && s.id === activeId);
      dispatch({
        type: "SET_ACTIVE",
        sessionId: ok ? activeId : (sessions[0] as any)?.id ?? null,
      });
    } catch {}
    showToast("ok", res.message);
  }, [dispatch]);

  const wipeAll = useCallback(() => {
    Alert.alert("Очистить всё", "Удалятся все сессии, чаты, проекты и файлы. Это нельзя отменить.", [
      { text: t("cancel"), style: "cancel" },
      {
        text: "Очистить", style: "destructive",
        onPress: async () => {
          try {
            // единая полная очистка: сессии, память, задачи, cron, kanban,
            // MCP, вебхуки, usage, настройки, провайдеры, файлы проектов
            await wipeAllData();
            dispatch({ type: "SET_SESSIONS", sessions: [] });
            dispatch({ type: "SET_ACTIVE", sessionId: null });
            dispatch({ type: "SET_TOKEN", token: null });
            dispatch({ type: "SET_PROFILE", profile: null });
            // Локальный UI поиска не должен показывать стёртые key/config до рефокуса.
            setSearchKeys({});
            setSearchKeysFailed(false);
            setSearchKeyDrafts({ brave: "", tavily: "" });
            setSearchCfg(normalizeSearchConfig({ order: DEFAULT_SEARCH_ORDER }));
            setSearchProbe(null);
            setSearchProbeAt("");
            showToast("ok", "Все данные очищены");
          } catch (e: any) {
            showToast("err", String(e?.message || e));
          }
        },
      },
    ]);
  }, [dispatch, t]);

  const quotaPct = state.profile?.quotaLimit
    ? Math.min(100, Math.round((state.profile.quotaUsed / state.profile.quotaLimit) * 100))
    : 0;

  const depts: (DeptDef & { key: DeptKey })[] = [
    { key: "account", title: t("grp_acc"), sub: isSynced ? `@${state.profile?.username}` : t("not_connected"), icon: "send" },
    { key: "agent", title: t("grp_agent"), sub: `${prefs.approvals}`, icon: "bolt" },
    { key: "appearance", title: t("grp_appearance"), sub: state.theme, icon: "eye" },
    { key: "voice", title: t("grp_voice"), sub: voiceCfg ? `${voiceCfg.ttsRate}×` : "—", icon: "mic" },
    { key: "memory", title: t("grp_memory"), sub: prefs.memoryEnabled === "1" ? t("connected") : t("not_connected"), icon: "bulb" },
    { key: "security", title: t("grp_security"), sub: prefs.redactSecrets === "1" ? t("connected") : t("not_connected"), icon: "check-circle" },
    { key: "data", title: t("grp_data"), sub: t("subscription"), icon: "box" },
    { key: "about", title: "О приложении", sub: APP_VERSION, icon: "info" },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingTop: insets.top + 6, paddingHorizontal: 16, paddingBottom: 10 }}>
        {!!dept && (
          <Pressable
            onPress={() => setDept(null)}
            hitSlop={8}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", marginLeft: -10 }}
            accessibilityLabel={t("back")}
          >
            <AppIcon name="arrow-left" size={22} color={theme.text} />
          </Pressable>
        )}
        <View style={{ flex: 1, marginLeft: 6 }}>
          <Text style={{ color: theme.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 }}>
            {dept ? depts.find((d) => d.key === dept)?.title ?? t("settings_title") : t("settings_title")}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        {/* корень — только список отделов со стрелками */}
        {dept === null && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            {depts.map((d, i) => (
              <View key={d.key}>
                {i > 0 && <DeptDivider theme={theme} />}
                <DeptRow dept={d} theme={theme} onPress={() => setDept(d.key)} />
              </View>
            ))}
          </View>
        )}

        {/* ── Аккаунт и синхронизация ── */}
        {dept === "account" && (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 20, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
              <View style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: theme.accent, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ color: theme.onAccent, fontSize: 16, fontWeight: "700" }}>{state.profile?.username?.slice(0, 2).toUpperCase() || "A"}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}>
                  {state.profile?.username || "Не синхронизировано"}
                </Text>
                <Text style={{ color: theme.mute, fontSize: 11, fontFamily: fonts.mono, marginTop: 2 }}>
                  {state.profile?.telegramId ? `tg_id ${state.profile.telegramId}` : "—"}
                </Text>
              </View>
              {state.profile?.premium && (
                <Text style={{ color: theme.warn, fontSize: 9, letterSpacing: 1, borderWidth: 1, borderColor: theme.border, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5 }}>PREMIUM</Text>
              )}
            </View>

            {state.profile && (
              <View style={{ marginTop: 12, padding: 14, borderRadius: 20, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 8 }}>
                  <Text style={{ color: theme.dim, fontSize: 12 }}>{t("daily_limit")}</Text>
                  <Text style={{ color: theme.text, fontSize: 12, fontFamily: fonts.mono }}>
                    {state.profile.quotaUsed.toLocaleString()} / {state.profile.quotaLimit.toLocaleString()} wt
                  </Text>
                </View>
                <View style={{ height: 7, borderRadius: 99, backgroundColor: theme.surface2, overflow: "hidden" }}>
                  <View style={{ width: `${quotaPct}%`, height: 7, borderRadius: 99, backgroundColor: theme.accent }} />
                </View>
              </View>
            )}

            <View style={{ marginTop: 12, padding: 14, borderRadius: 20, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
              {isSynced ? (
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ color: theme.ok, fontSize: 13 }}>●</Text>
                    <Text style={{ color: theme.text, fontSize: 14, fontWeight: "600" }}>{t("sync_done")}</Text>
                  </View>
                  <Pressable onPress={logout}><Text style={{ color: theme.danger, fontSize: 13 }}>{t("delete")}</Text></Pressable>
                </View>
              ) : (
                <>
                  <Text style={{ color: theme.dim, fontSize: 12.5, lineHeight: 19, marginBottom: 10 }}>
                    Введи username — бот @aiAsobot отправит запрос на подтверждение в личку. После подтверждения аккаунт и лимиты будут общие.
                  </Text>
                  <TextField value={username} onChangeText={setUsername} placeholder={t("sync_username_ph")} />
                  <View style={{ height: 10 }} />
                  <PrimaryButton title={t("sync_send")} onPress={doSync} disabled={syncing || !username.trim()} />
                  {status === "pending" && (
                    <View style={{ marginTop: 10, gap: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 9, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface2 }}>
                        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.warn }} />
                        <Text style={{ color: theme.warn, fontSize: 11 }}>{t("sync_pending")}</Text>
                      </View>
                      <Button title="Отменить" variant="ghost" onPress={cancelSync} />
                    </View>
                  )}
                  {status === "error" && (
                    <Text style={{ color: theme.danger, fontSize: 12, marginTop: 8 }}>{t("sync_error")} — проверь username</Text>
                  )}
                </>
              )}
            </View>
          </>
        )}

        {/* ── Агент (Hermes: max_turns, approvals, compression) ── */}
        {dept === "agent" && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 8 }}>{t("approvals_mode")}</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {(["smart", "manual", "off"] as const).map((v) => (
                  <Chip
                    key={v}
                    label={v === "smart" ? t("approvals_smart") : v === "manual" ? t("approvals_manual") : t("approvals_off")}
                    active={prefs.approvals === v}
                    onPress={() => setPref("approvals", v)}
                  />
                ))}
              </View>
            </View>
            <DeptDivider theme={theme} />
            {/* Разрешения по типам: терминал / файлы / сеть. */}
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 4 }}>Разрешения инструментов</Text>
              <Text style={{ color: theme.dim, fontSize: 11.5, lineHeight: 17, marginBottom: 10 }}>
                allow — выполнять сразу, ask — спрашивать перед каждым вызовом, deny — запретить.
                Команда терминала может читать файлы и ходить в сеть, поэтому для неё действуют все три разрешения.
              </Text>
              {!permsLoaded ? (
                <Text style={{ color: theme.mute, fontSize: 12 }}>Загрузка…</Text>
              ) : permsFailed ? (
                <>
                  <Text style={{ color: theme.danger, fontSize: 12.5, lineHeight: 18, marginBottom: 10 }}>
                    Не удалось прочитать разрешения — конфиг агента повреждён или хранилище недоступно.
                  </Text>
                  <Button
                    title="Сбросить настройки агента"
                    variant="secondary"
                    loading={permBusy}
                    disabled={permBusy}
                    onPress={handleResetPermissions}
                  />
                </>
              ) : (
                <>
                  {([
                    ["terminal", "Терминал", "run_command"],
                    ["files", "Файлы", "чтение / запись / список"],
                    ["network", "Сеть", "поиск, погода, MCP"],
                  ] as [PermissionKind, string, string][]).map(([kind, label, sub]) => (
                    <View key={kind} style={{ marginBottom: 10 }}>
                      <View style={{ flexDirection: "row", alignItems: "baseline", marginBottom: 5 }}>
                        <Text style={{ color: theme.text, fontSize: 13, flex: 1 }}>{label}</Text>
                        <Text style={{ color: theme.mute, fontSize: 10.5 }}>{sub}</Text>
                      </View>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {([
                          ["allow", "Разрешить"],
                          ["ask", "Спрашивать"],
                          ["deny", "Запретить"],
                        ] as [PermissionMode, string][]).map(([mode, text]) => (
                          <Chip
                            key={mode}
                            label={text}
                            accessibilityLabel={`${label}: ${text}`}
                            active={perms[kind] === mode}
                            disabled={permBusy}
                            onPress={() => void setPermission(kind, mode)}
                          />
                        ))}
                      </View>
                    </View>
                  ))}
                  {permBusy && <Text style={{ color: theme.mute, fontSize: 11.5 }}>Сохранение…</Text>}
                </>
              )}
            </View>
            <DeptDivider theme={theme} />
            <View style={{ paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.surface, flexDirection: "row", alignItems: "center" }}>
              <Text style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>{t("compression")}</Text>
              <Toggle
                value={prefs.compression === "1"}
                onChange={(v) => setPref("compression", v ? "1" : "0")}
                theme={theme}
              />
            </View>
            <DeptDivider theme={theme} />
            {/* Уведомления о результате: по умолчанию включены. */}
            <View style={{ paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.surface, flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={{ color: theme.text, fontSize: 13.5 }}>{t("notify_done_title")}</Text>
                <Text style={{ color: theme.dim, fontSize: 11.5, marginTop: 2 }}>
                  {state.lang === "en"
                    ? "Notify when the agent finishes or fails while the app is in background"
                    : "Уведомлять, когда агент закончил или упал, пока приложение свёрнуто"}
                </Text>
              </View>
              <Toggle
                value={notifyOn}
                onChange={async (v) => {
                  setNotifyOn(v);
                  await setNotifyEnabled(v);
                  if (v) await ensureNotifyPermission();
                }}
                theme={theme}
              />
            </View>
            <DeptDivider theme={theme} />
            <Row label={t("providers")} onPress={() => navigation.navigate("Providers")} value="" theme={theme} />
            <DeptDivider theme={theme} />

            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 4 }}>Навыки (SKILL.md)</Text>
              <Text style={{ color: theme.dim, fontSize: 11.5, lineHeight: 17, marginBottom: 8 }}>
                Агент создаёт их сам после сложных задач. Нажми на навык, чтобы посмотреть тело.
              </Text>
              {skills.length === 0 ? (
                <Text style={{ color: theme.mute, fontSize: 12.5, marginBottom: 6 }}>Навыков пока нет.</Text>
              ) : (
                skills.map((s) => (
                  <Pressable
                    key={s.name}
                    onPress={async () => setSkillBody(await viewSkill(s.name))}
                    android_ripple={{ color: theme.ripple }}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", paddingVertical: 8, opacity: pressed ? 0.8 : 1 })}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600", fontFamily: fonts.mono }}>{s.name}</Text>
                      <Text style={{ color: theme.dim, fontSize: 11.5, marginTop: 1 }} numberOfLines={1}>{s.description}</Text>
                    </View>
                    <Pressable onPress={() => void handleDeleteSkill(s.name)} hitSlop={8} style={{ padding: 4 }}>
                      <AppIcon name="delete" size={17} color={theme.danger} />
                    </Pressable>
                  </Pressable>
                ))
              )}
              {skillBody !== null && (
                <View style={{ marginTop: 6 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                    <Text style={{ color: theme.accentHi, fontSize: 11, fontFamily: fonts.mono }}>SKILL.md</Text>
                    <Pressable onPress={() => setSkillBody(null)}><Text style={{ color: theme.dim, fontSize: 11 }}>скрыть</Text></Pressable>
                  </View>
                  <Text style={{ color: theme.text, fontSize: 11.5, fontFamily: fonts.mono, lineHeight: 16 }} numberOfLines={12}>
                    {skillBody.slice(0, 2500)}
                  </Text>
                </View>
              )}
              <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 10 }} />
              <TextInput
                value={skillDraft.name}
                onChangeText={(v) => setSkillDraft({ ...skillDraft, name: v })}
                placeholder="имя (латиница/дефисы)"
                placeholderTextColor={theme.mute}
                autoCapitalize="none"
                style={[inputStyle(theme), { fontFamily: fonts.mono }]}
              />
              <View style={{ height: 6 }} />
              <TextInput
                value={skillDraft.description}
                onChangeText={(v) => setSkillDraft({ ...skillDraft, description: v })}
                placeholder="описание (по чему искать)"
                placeholderTextColor={theme.mute}
                style={inputStyle(theme)}
              />
              <View style={{ height: 6 }} />
              <TextInput
                value={skillDraft.body}
                onChangeText={(v) => setSkillDraft({ ...skillDraft, body: v })}
                placeholder="тело навыка: шаги, команды, питфоллы"
                placeholderTextColor={theme.mute}
                multiline
                style={[inputStyle(theme), { minHeight: 70, textAlignVertical: "top" }]}
              />
              <View style={{ height: 8 }} />
              <Button title="Сохранить навык" variant="primary" onPress={handleSaveSkill} />
              <View style={{ height: 8 }} />
              <Button
                title="Запустить куратора (архив старых)"
                variant="ghost"
                onPress={async () => {
                  const msg = await runCurator();
                  showToast("info", msg.slice(0, 120));
                  await refreshAgent();
                }}
              />
            </View>
            <DeptDivider theme={theme} />
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 8 }}>
                Делегация: {prefs.delegationMax} параллельно
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {(["1", "3", "5"] as const).map((v) => (
                  <Chip key={v} label={v} active={prefs.delegationMax === v} onPress={() => setPref("delegationMax", v)} />
                ))}
              </View>
            </View>
            <DeptDivider theme={theme} />
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 4 }}>Тулсеты</Text>
              <Text style={{ color: theme.dim, fontSize: 11.5, lineHeight: 17, marginBottom: 6 }}>
                Выключенный набор модели не отдаётся. Изменения — со следующего хода.
              </Text>
              {!toolsetsLoaded ? (
                <Text style={{ color: theme.mute, fontSize: 12 }}>Загрузка…</Text>
              ) : toolsetsFailed ? (
                <>
                  <Text style={{ color: theme.danger, fontSize: 12.5, lineHeight: 18, marginBottom: 10 }}>
                    Не удалось загрузить список тулсетов: настройки повреждены или хранилище недоступно.
                  </Text>
                  <Button
                    title="Сбросить настройки тулсетов"
                    variant="secondary"
                    loading={toolsetsBusy}
                    disabled={toolsetsBusy}
                    onPress={() => void handleResetToolsets()}
                  />
                </>
              ) : toolsets.length === 0 ? (
                <Text style={{ color: theme.mute, fontSize: 12 }}>Нет доступных тулсетов.</Text>
              ) : (
                toolsets.map((ts, i) => (
                  <View key={ts.name}>
                    {i > 0 && <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 2 }} />}
                    <View style={{ flexDirection: "row", alignItems: "center", paddingVertical: 8 }}>
                      <View style={{ flex: 1, paddingRight: 10 }}>
                        <Text style={{ color: theme.text, fontSize: 13, fontFamily: fonts.mono }}>{ts.name}</Text>
                        <Text style={{ color: theme.dim, fontSize: 11.5, marginTop: 1 }} numberOfLines={2}>
                          {ts.description}
                        </Text>
                      </View>
                      <Toggle
                        value={ts.enabled}
                        onChange={(v) => void toggleToolset(ts.name, v)}
                        theme={theme}
                        disabled={toolsetsBusy}
                        accessibilityLabel={`Тулсет ${ts.name}: ${ts.description}`}
                      />
                    </View>
                  </View>
                ))
              )}
              {toolsetsBusy && (
                <Text style={{ color: theme.mute, fontSize: 11.5, marginTop: 4 }}>Сохранение…</Text>
              )}
            </View>
            <DeptDivider theme={theme} />
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 4 }}>Поиск в интернете</Text>
              <Text style={{ color: theme.dim, fontSize: 11.5, lineHeight: 17, marginBottom: 8 }}>
                Провайдеры пробуются по порядку; при DNS/сетевой ошибке, HTTP 4xx/5xx или пустом
                результате поиск автоматически переходит к следующему. Неофициальные провайдеры
                без ключа нестабильны. Ключи Brave/Tavily хранятся только в приватном хранилище.
              </Text>
              {!SEARCH_AVAILABLE && (
                <Text style={{ color: theme.warn, fontSize: 11.5, lineHeight: 17, marginBottom: 8 }}>
                  В web-превью поиск и ключи недоступны: браузер блокирует сетевые запросы (CORS),
                  а приватного хранилища нет. Проверяй на телефоне.
                </Text>
              )}
              {searchKeysFailed && (
                <Text style={{ color: theme.danger, fontSize: 11.5, lineHeight: 17, marginBottom: 8 }}>
                  Не удалось прочесть приватное хранилище ключей — ключи не загружены.
                </Text>
              )}
              {!searchCfgLoaded ? (
                <Text style={{ color: theme.mute, fontSize: 12 }}>Загрузка…</Text>
              ) : (
                searchCfg.order.map((id, i) => {
                  const meta = SEARCH_PROVIDERS.find((p) => p.id === id);
                  if (!meta) return null;
                  const enabled = !searchCfg.disabled.includes(id);
                  const keyId = id === "brave" || id === "tavily" ? id : null;
                  const keySaved = keyId ? Boolean(searchKeys[keyId]) : false;
                  const canUp = i > 0 && !searchBusy;
                  const canDown = i < searchCfg.order.length - 1 && !searchBusy;
                  return (
                    <View key={id}>
                      {i > 0 && <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 8 }} />}
                      <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
                        <View style={{ flex: 1, paddingRight: 10 }}>
                          <Text style={{ color: theme.text, fontSize: 13, fontFamily: fonts.mono }}>{meta.name}</Text>
                          <Text style={{ color: theme.dim, fontSize: 11.5, marginTop: 2 }}>{meta.host}</Text>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 5 }}>
                            {meta.unstable && (
                              <Text style={{ color: theme.warn, fontSize: 10, borderWidth: 1, borderColor: theme.border, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 }}>
                                нестабильный · без ключа
                              </Text>
                            )}
                            {meta.keyRequired && (
                              <Text
                                style={{
                                  color: searchKeysFailed ? theme.danger : keySaved ? theme.ok : theme.dim,
                                  fontSize: 10,
                                  borderWidth: 1,
                                  borderColor: theme.border,
                                  borderRadius: 4,
                                  paddingHorizontal: 5,
                                  paddingVertical: 1,
                                }}
                              >
                                {searchKeysFailed ? "хранилище недоступно" : keySaved ? "ключ сохранён" : "нужен ключ"}
                              </Text>
                            )}
                          </View>
                        </View>
                        <View style={{ alignItems: "flex-end" }}>
                          <Toggle
                            value={enabled}
                            onChange={(v) => toggleSearchProvider(id, v)}
                            theme={theme}
                            disabled={searchBusy}
                            accessibilityLabel={`Поиск ${meta.name}: ${enabled ? "включён" : "выключен"}`}
                          />
                          <View style={{ flexDirection: "row", marginTop: 4 }}>
                            <Pressable
                              onPress={() => moveSearchProvider(id, -1)}
                              disabled={!canUp}
                              accessibilityRole="button"
                              accessibilityLabel={`Поднять ${meta.name} выше`}
                              style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: canUp ? 1 : 0.25 }}
                            >
                              <Text style={{ color: theme.text, fontSize: 18 }}>↑</Text>
                            </Pressable>
                            <Pressable
                              onPress={() => moveSearchProvider(id, 1)}
                              disabled={!canDown}
                              accessibilityRole="button"
                              accessibilityLabel={`Опустить ${meta.name} ниже`}
                              style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: canDown ? 1 : 0.25 }}
                            >
                              <Text style={{ color: theme.text, fontSize: 18 }}>↓</Text>
                            </Pressable>
                          </View>
                        </View>
                      </View>
                      {keyId && SEARCH_AVAILABLE && (
                        <View style={{ marginTop: 6 }}>
                          <TextInput
                            value={searchKeyDrafts[keyId]}
                            onChangeText={(v) => setSearchKeyDrafts((p) => ({ ...p, [keyId]: v }))}
                            placeholder={keySaved ? `заменить ключ ${meta.name}` : `API-ключ ${meta.name}`}
                            placeholderTextColor={theme.mute}
                            secureTextEntry
                            autoCapitalize="none"
                            autoCorrect={false}
                            accessibilityLabel={`API-ключ ${meta.name}`}
                            style={[inputStyle(theme), { fontFamily: fonts.mono }]}
                          />
                          <View style={{ flexDirection: "row", gap: 8, marginTop: 6 }}>
                            <Button
                              title={keySaved ? "Заменить ключ" : "Сохранить ключ"}
                              variant="secondary"
                              fullWidth
                              style={{ flex: 1 }}
                              loading={searchBusy}
                              disabled={searchBusy}
                              onPress={() => void saveProviderKey(keyId)}
                            />
                            {keySaved && (
                              <Button
                                title="Удалить"
                                variant="danger"
                                style={{ flex: 1 }}
                                disabled={searchBusy}
                                onPress={() => void removeProviderKey(keyId)}
                              />
                            )}
                          </View>
                        </View>
                      )}
                    </View>
                  );
                })
              )}
              <View style={{ height: 10 }} />
              <Button
                title="Проверить поиск"
                variant="secondary"
                fullWidth
                loading={searchBusy}
                disabled={searchBusy || !searchCfgLoaded || !SEARCH_AVAILABLE}
                onPress={() => void runSearchProbe()}
              />
              {searchProbeCurrent && (
                <Text
                  accessibilityLiveRegion="polite"
                  style={{ color: theme.dim, fontSize: 11.5, marginTop: 8 }}
                >
                  Проверяю: {searchProbeCurrent}…
                </Text>
              )}
              {searchProbe && searchProbe.length > 0 && (
                <View style={{ marginTop: 10 }} accessibilityLiveRegion="polite">
                  <Text style={{ color: theme.dim, fontSize: 11.5, marginBottom: 4 }}>
                    Проверка запроса «новости сегодня»{searchProbeAt ? ` · ${searchProbeAt}` : ""}
                  </Text>
                  {searchProbe.map((a) => {
                    const skipped = a.status === "disabled" || a.status === "no_key";
                    return (
                      <View key={a.id} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", paddingVertical: 4 }}>
                        <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                          <Text style={{ color: theme.text, fontSize: 12, fontFamily: fonts.mono }}>{a.name}</Text>
                          <Text style={{ color: theme.dim, fontSize: 11 }}>{a.host}</Text>
                        </View>
                        <View style={{ flexShrink: 1, maxWidth: "58%", alignItems: "flex-end" }}>
                          <Text
                            numberOfLines={2}
                            style={{
                              color: skipped ? theme.mute : a.status === "ok" ? theme.ok : theme.danger,
                              fontSize: 11.5,
                              textAlign: "right",
                            }}
                          >
                            {describeSearchAttempt(a)}
                          </Text>
                          <Text style={{ color: theme.mute, fontSize: 11, fontFamily: fonts.mono }}>
                            {skipped ? "—" : `${a.durationMs} мс`}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          </View>
        )}

        {/* ── Внешний вид ── */}
        {dept === "appearance" && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 4 }}>Тема — «Кровь»</Text>
              <Text style={{ color: theme.dim, fontSize: 12.5, lineHeight: 18 }}>
                Чёрный фон, белый текст, красный точечно. Второй темы нет и системной
                она не подчиняется.
              </Text>
            </View>
          </View>
        )}

        {/* ── Голос (Hermes stt/tts) ── */}
        {dept === "voice" && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 8 }}>Голос</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Chip
                  label="Системный"
                  active={!voiceCfg?.ttsVoice}
                  onPress={() => void patchVoice({ ttsVoice: "" })}
                />
                {voices.slice(0, 8).map((v) => (
                  <Chip
                    key={v.id}
                    label={v.name.length > 22 ? v.name.slice(0, 22) + "…" : v.name}
                    active={voiceCfg?.ttsVoice === v.id}
                    onPress={() => void patchVoice({ ttsVoice: v.id })}
                  />
                ))}
              </View>
              {voices.length === 0 && (
                <Text style={{ color: theme.mute, fontSize: 11.5, marginTop: 6 }}>
                  Android не отдал список голосов — останется системный.
                </Text>
              )}

              <Text style={{ color: theme.text, fontSize: 13.5, marginTop: 14, marginBottom: 8 }}>Скорость: {voiceCfg?.ttsRate ?? 1.0}×</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                  <Chip
                    key={r}
                    label={`${r}×`}
                    active={(voiceCfg?.ttsRate ?? 1) === r}
                    onPress={() => void patchVoice({ ttsRate: r })}
                  />
                ))}
              </View>
            </View>
            <DeptDivider theme={theme} />
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Button
                title="Проверить голос"
                variant="ghost"
                onPress={async () => {
                  if (!ttsAvailable()) {
                    showToast("err", "Озвучка появится после пересборки dev-клиента");
                    return;
                  }
                  const cfg = voiceCfg || (await loadVoiceConfig());
                  const sample = cfg.ttsLang.startsWith("en")
                    ? "Hello. This is the Aso voice. You can change voice and speed here."
                    : "Привет. Это голос Aso. Голос и скорость можно поменять здесь.";
                  const ok = await speakText(sample, { cfg });
                  if (!ok) showToast("err", "Не удалось запустить синтез речи");
                }}
              />
              {!ttsAvailable() && (
                <Text style={{ color: theme.warn, fontSize: 11.5, marginTop: 8, lineHeight: 16 }}>
                  expo-speech установлен, но нативный модуль появится только после пересборки dev-клиента.
                </Text>
              )}
            </View>
          </View>
        )}

        {/* ── Память ── */}
        {dept === "memory" && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 4 }}>Что агент помнит</Text>
              <Text style={{ color: theme.dim, fontSize: 11.5, lineHeight: 17, marginBottom: 2 }}>
                Два хранилища как в Hermes. Нажми на запись, чтобы изменить; счётчик — те же
                лимиты, что у агента. Переполнение не вытесняет старое: запись просто не сохранится.
              </Text>
              <Text style={{ color: theme.mute, fontSize: 11, fontFamily: fonts.mono }}>
                {!memLoaded
                  ? "загрузка…"
                  : memFailed
                    ? "счётчик недоступен"
                    : `всего ${memUse.user.used + memUse.memory.used}/${memUse.user.limit + memUse.memory.limit} симв.`}
              </Text>
            </View>
            <DeptDivider theme={theme} />
            {renderMemorySection("user", "USER · факты о пользователе", "Имя, роль, предпочтения, жёсткие правила.")}
            <DeptDivider theme={theme} />
            {renderMemorySection("memory", "MEMORY · заметки агента", "Окружение, конвенции, уроки прошлых сессий.")}
            <DeptDivider theme={theme} />
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Button title="Очистить память" variant="danger" disabled={memBusy || !memLoaded} onPress={handleClearMemory} />
            </View>
            <DeptDivider theme={theme} />
            <View style={{ paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.surface, flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={{ color: theme.text, fontSize: 13.5 }}>{t("memory_enabled")}</Text>
                <Text style={{ color: theme.dim, fontSize: 11.5, marginTop: 2 }}>
                  {prefs.memoryEnabled === "1"
                    ? "Включено — агент подмешивает память в контекст"
                    : "Выключено — агент не подмешивает память в контекст"}
                </Text>
              </View>
              <Toggle
                value={prefs.memoryEnabled === "1"}
                onChange={(v) => setPref("memoryEnabled", v ? "1" : "0")}
                theme={theme}
              />
            </View>
          </View>
        )}

        {/* ── Безопасность ── */}
        {dept === "security" && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            <View style={{ paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.surface, flexDirection: "row", alignItems: "center" }}>
              <Text style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>{t("redact_secrets")}</Text>
              <Toggle
                value={prefs.redactSecrets === "1"}
                onChange={(v) => setPref("redactSecrets", v ? "1" : "0")}
                theme={theme}
              />
            </View>
            <DeptDivider theme={theme} />
            <View style={{ paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.surface, flexDirection: "row", alignItems: "center" }}>
              <Text style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>Подтверждать опасные действия</Text>
              <Toggle
                value={security.confirmDangerous}
                onChange={(v) => void setSecurity({ confirmDangerous: v })}
                theme={theme}
              />
            </View>
            <DeptDivider theme={theme} />
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 4 }}>Блок-лист сайтов</Text>
              <Text style={{ color: theme.dim, fontSize: 11.5, marginBottom: 8 }}>
                По одному домену на строку — поиск их не покажет.
              </Text>
              <TextInput
                value={blocklistText}
                onChangeText={setBlocklistText}
                onEndEditing={() => void setSecurity({ websiteBlocklist: blocklistText.split("\n").map((x) => x.trim()).filter(Boolean) })}
                placeholder="example.com"
                placeholderTextColor={theme.mute}
                multiline
                autoCapitalize="none"
                style={{ minHeight: 66, color: theme.text, fontSize: 13, fontFamily: fonts.mono, textAlignVertical: "top" }}
              />
            </View>
          </View>
        )}

        {/* ── Данные ── */}
        {dept === "data" && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            <Row label="Экспорт данных" onPress={exportData} value="" theme={theme} />
            <DeptDivider theme={theme} />
            <Row label="Импорт данных" onPress={importData} value="" theme={theme} />
            <DeptDivider theme={theme} />
            <Pressable
              onPress={wipeAll}
              android_ripple={{ color: theme.ripple }}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 12, backgroundColor: theme.surface, opacity: pressed ? 0.85 : 1 })}
            >
              <Text style={{ color: theme.danger, fontSize: 13.5, flex: 1 }}>Очистить все данные</Text>
              <AppIcon name="delete" size={18} color={theme.danger} />
            </Pressable>
          </View>
        )}

        {/* ── О приложении ── */}
        {dept === "about" && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, padding: 14 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: theme.text, fontSize: 13.5 }}>Версия</Text>
              <Text style={{ color: theme.dim, fontSize: 13, fontFamily: fonts.mono }}>{APP_VERSION}</Text>
            </View>
            <View style={{ height: 8 }} />
            <Text style={{ color: theme.dim, fontSize: 12.5, lineHeight: 18 }}>
              Aso-z — мобильный AI-ассистент. Код открыт на GitHub. Возникла проблема? Скажи в чате поддержке.
            </Text>
            <View style={{ height: 12 }} />
            {/* Журнал: одна кнопка, чтобы прислать всё «как было» без расспросов. */}
            <Pressable
              onPress={async () => {
                const log = dumpTrace();
                await Clipboard.setStringAsync(log || "журнал пуст");
                Alert.alert("Журнал скопирован", `${log.split("\n").length} строк — вставляй в чат.`);
              }}
              android_ripple={{ color: theme.ripple }}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                paddingVertical: 11,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: theme.border,
                backgroundColor: theme.surface2 ?? theme.surface,
                opacity: pressed ? 0.85 : 1,
              })}
            >
              <Text style={{ color: theme.text, fontSize: 13 }}>Скопировать журнал</Text>
            </Pressable>
            <View style={{ height: 10 }} />
            <Text style={{ color: theme.dim, fontSize: 11, lineHeight: 16 }}>
              Встроенный Linux-рантайм основан на компонентах проекта Termux (GPLv3): bootstrap, bash, coreutils, apt, dpkg. Исходный код: github.com/termux/termux-packages. Рантайм исполняет готовые бинарники Termux как отдельные процессы и не модифицирует их код.
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function inputStyle(c: any) {
  return {
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 10,
    backgroundColor: c.surface2,
    color: c.text,
    fontSize: 13,
    paddingHorizontal: 12,
    paddingVertical: 9,
  };
}

function Row({ label, onPress, value, theme }: { label: string; onPress: () => void; value: string; theme: any }) {
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: theme.ripple }}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 12, backgroundColor: theme.surface, opacity: pressed ? 0.85 : 1 })}
    >
      <Text style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>{label}</Text>
      <Text style={{ color: theme.accentHi, fontSize: 12, fontFamily: fonts.mono }}>{value}</Text>
      <AppIcon name="chevron-right" size={18} color={theme.mute} />
    </Pressable>
  );
}
