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
import { Lang } from "../i18n";
import { TextField, PrimaryButton } from "../components/ui";
import { requestSync, pollSync, fetchProfile } from "../core/sync";
import { saveAgentConfig } from "../core/agentConfig";
import { saveVoiceConfig, loadVoiceConfig, VoiceConfig } from "../core/voice";
import { listTtsVoices, speakText, ttsAvailable, TtsVoice } from "../core/tts";
import { DEFAULT_SECURITY_CONFIG, loadSecurity, saveSecurity, SecurityConfig } from "../core/security";
import { exportBackupToFile, importBackupFromFile, wipeAllData } from "../core/backup";
import * as Clipboard from "expo-clipboard";
import { dumpTrace } from "../core/trace";
import { notifyEnabled, setNotifyEnabled, ensureNotifyPermission } from "../core/agentNotify";
import { listSkills, viewSkill, saveSkill, deleteSkill } from "../core/skills";
import { memorySnapshot, clearMemory } from "../core/memory";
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
  sttEnabled: "aso_stt_enabled",
  memoryEnabled: "aso_memory_enabled",
  redactSecrets: "aso_redact_secrets",
  delegationMax: "aso_delegation_max",
};
const PREF_DEFAULTS = {
  approvals: "smart",
  compression: "1",
  sttEnabled: "0",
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
  // Экран показывал дефолты, даже если движок голоса хранит другое:
  // источник правды для STT — core/voice, а не локальный PREF.
  try {
    const { loadVoiceConfig } = await import("../core/voice");
    const vc = await loadVoiceConfig();
    out.voiceInput = vc.sttEnabled ? "1" : "0";
    out.sttLang = vc.sttLang;
  } catch {}
  return out;
}
async function savePref(name: string, value: string) {
  try { await AsyncStorage.setItem((PREFS as any)[name], value); } catch {}
}

type DeptKey = "account" | "agent" | "appearance" | "voice" | "memory" | "security" | "data" | "about";

export function SettingsScreen({ navigation }: { navigation: any }) {
  const { state, theme, dispatch, t } = useApp();
  const insets = useSafeAreaInsets();
  const isTablet = useIsTablet();

  const [dept, setDept] = useState<DeptKey | null>(null);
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

  const setLang = (l: Lang) => dispatch({ type: "SET_LANG", lang: l });

  // пресеты агента (локальный стор до движка agent-config)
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

  const patchVoice = useCallback(async (patch: Partial<VoiceConfig>) => {
    const next = await saveVoiceConfig(patch);
    setVoiceCfg(next);
    if (patch.ttsLang) setVoices(await listTtsVoices(next.ttsLang.slice(0, 2)));
  }, []);

  // ── Память и навыки: переехали из отдельного AgentSettings.
  const [memoryText, setMemoryText] = useState("");
  const [skills, setSkills] = useState<{ name: string; description: string }[]>([]);
  const [skillBody, setSkillBody] = useState<string | null>(null);
  const [skillDraft, setSkillDraft] = useState({ name: "", description: "", body: "" });

  const refreshAgent = useCallback(async () => {
    setMemoryText((await memorySnapshot().catch(() => "")) || "Память пуста.");
    setSkills(await listSkills().catch(() => []));
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshAgent();
    }, [refreshAgent]),
  );

  const handleClearMemory = useCallback(() => {
    Alert.alert("Очистить память", "Удалить все факты о пользователе и заметки агента?", [
      { text: "Отмена", style: "cancel" },
      {
        text: "Очистить",
        style: "destructive",
        onPress: async () => {
          await clearMemory();
          setMemoryText("Память пуста.");
          showToast("ok", "Память очищена");
        },
      },
    ]);
  }, []);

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
    if (name === "approvals") void saveAgentConfig({ approvalsMode: value as any });
    else if (name === "compression") void saveAgentConfig({ compressionEnabled: value !== "0" });
    else if (name === "memoryEnabled") void saveAgentConfig({ memoryEnabled: value !== "0" });
    else if (name === "delegationMax") void saveAgentConfig({ maxConcurrentChildren: parseInt(value, 10) || 2 });
    else if (name === "sttEnabled") void saveVoiceConfig({ sttEnabled: value === "1" });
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
    { key: "appearance", title: t("grp_appearance"), sub: `${state.theme} · ${state.lang}`, icon: "eye" },
    { key: "voice", title: t("grp_voice"), sub: prefs.sttEnabled === "1" ? "STT вкл" : "STT выкл", icon: "mic" },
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
            <DeptDivider theme={theme} />
            <View style={{ padding: 14, backgroundColor: theme.surface }}>
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 8 }}>Язык</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Chip label="RU" active={state.lang === "ru"} onPress={() => setLang("ru")} />
                <Chip label="EN" active={state.lang === "en"} onPress={() => setLang("en")} />
              </View>
            </View>
          </View>
        )}

        {/* ── Голос (Hermes stt/tts) ── */}
        {dept === "voice" && (
          <View style={{ borderRadius: 20, borderWidth: 1, borderColor: theme.border, overflow: "hidden" }}>
            <View style={{ paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.surface, flexDirection: "row", alignItems: "center" }}>
              <Text style={{ color: theme.text, fontSize: 13.5, flex: 1 }}>{t("stt_enabled")}</Text>
              <Toggle
                value={prefs.sttEnabled === "1"}
                onChange={(v) => {
                  setPref("sttEnabled", v ? "1" : "0");
                  void patchVoice({ sttEnabled: v });
                }}
                theme={theme}
              />
            </View>
            <DeptDivider theme={theme} />

            <View style={{ paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.surface, flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={{ color: theme.text, fontSize: 13.5 }}>Озвучивать ответы</Text>
                <Text style={{ color: theme.dim, fontSize: 11.5, marginTop: 2 }}>Кнопка динамика под ответом агента</Text>
              </View>
              <Toggle
                value={!!voiceCfg?.ttsEnabled}
                onChange={(v) => void patchVoice({ ttsEnabled: v })}
                theme={theme}
              />
            </View>
            <DeptDivider theme={theme} />

            <View style={{ padding: 14, backgroundColor: theme.surface, opacity: voiceCfg?.ttsEnabled ? 1 : 0.5 }}>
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

              <View style={{ height: 12 }} />
              <Button
                title="Проверить голос"
                variant="ghost"
                onPress={async () => {
                  if (!ttsAvailable()) {
                    showToast("err", "Озвучка появится после пересборки dev-клиента");
                    return;
                  }
                  const cfg = { ...(voiceCfg || (await loadVoiceConfig())), ttsEnabled: true };
                  const ok = await speakText("Привет. Это голос Aso. Скорость и голос можно поменять здесь.", { force: true, cfg });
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
              <Text style={{ color: theme.text, fontSize: 13.5, marginBottom: 6 }}>Что агент помнит</Text>
              <Text style={{ color: theme.dim, fontSize: 12, lineHeight: 18, marginBottom: 10 }}>{memoryText.slice(0, 1200)}</Text>
              <Button title="Очистить память" variant="danger" onPress={handleClearMemory} />
            </View>
            <DeptDivider theme={theme} />
            <View style={{ paddingHorizontal: 14, paddingVertical: 10, backgroundColor: theme.surface, flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={{ color: theme.text, fontSize: 13.5 }}>{t("memory_enabled")}</Text>
                <Text style={{ color: theme.dim, fontSize: 11.5, marginTop: 2 }}>Выключено — агент не подмешивает память в контекст</Text>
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
