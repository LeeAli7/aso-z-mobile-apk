/**
 * ConnectorsScreen — коннекторы, корень-список из 3 отделов-подокон.
 *
 * Отделы: Мессенджеры / MCP-серверы / Вебхуки.
 * Корень — только список, внутри — контролы.
 *
 * NATIVE OWNER (Арес): движок connectors (platforms status, MCP
 * add/list/test/remove, webhooks) — заменить AsyncStorage-стор ниже
 * на вызовы движка, UI не менять.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useIsFocused } from "@react-navigation/native";
import { AccessibilityInfo, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { listMcpServers, addMcpServer, removeMcpServer, setMcpEnabled, toUiMcp, listWebhooks, addWebhook, removeWebhook, toUiWebhooks } from "../core/connectors";
import { mcpRestart, mcpTools, suspendMcp } from "../core/mcp";
import { redactSecrets } from "../core/security";
import { AppIcon } from "../design-system/components/AppIcon";
import Toggle from "../design-system/components/Toggle";
import { useApp } from "../store/AppStore";
import { fonts } from "../theme/tokens";
import { confirmDangerous } from "../core/confirm";
import { Button } from "../design-system/components/Button";
import { DeptRow, DeptDivider, DeptBack, DeptDef } from "../components/Dept";
import { useIsTablet } from "../layout/useIsTablet";

interface Mcp {
  id: string;
  name: string;
  target: string;
  transport: "stdio" | "http";
  enabled: boolean;
}
interface Wh { id: string; name: string; events: string }

/** Состояние проверки MCP-сервера (не сохраняется: живой статус на момент экрана). */
type McpProbe =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; tools: number; at: number }
  | { state: "error"; message: string; at: number }
  | { state: "off" }
  | { state: "local" };

function initialProbe(m: Mcp): McpProbe {
  if (!m.enabled) return { state: "off" };
  if (m.transport !== "http") return { state: "local" };
  return { state: "idle" };
}

type DeptKey = "messengers" | "mcp" | "webhooks";

export function ConnectorsScreen({ navigation }: { navigation: any }) {
  const { state, theme, t } = useApp();
  const insets = useSafeAreaInsets();
  const isTablet = useIsTablet();
  const isFocused = useIsFocused();
  const [dept, setDept] = useState<DeptKey | null>(null);
  const [mcp, setMcp] = useState<Mcp[]>([]);
  const [mcpProbe, setMcpProbe] = useState<Record<string, McpProbe>>({});
  const [mcpLoaded, setMcpLoaded] = useState(false);
  const [togglePending, setTogglePending] = useState<Record<string, boolean>>({});
  const [wh, setWh] = useState<Wh[]>([]);
  const [mcpDraft, setMcpDraft] = useState({ name: "", target: "" });
  const [whDraft, setWhDraft] = useState({ name: "", events: "" });
  const mountedRef = useRef(true);
  const mcpVisibleRef = useRef(false);
  const probeSeq = useRef<Record<string, number>>({});
  const probeActive = useRef<Record<string, number>>({});
  const knownMcpIds = useRef<Set<string>>(new Set());
  const loadSeq = useRef(0);
  const toggleBusy = useRef<Set<string>>(new Set());
  // Запрошенные проверки переживают вытеснение одного load() другим:
  // load("all") из mount не должен пропасть из-за параллельного load([]).
  const pendingProbes = useRef<{ all: boolean; ids: Set<string> }>({ all: false, ids: new Set() });
  const mcpAddBusy = useRef(false);
  const [mcpAdding, setMcpAdding] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Живой ping MCP: initialize + tools/list. Для stdio не запускаем —
  // это честный статус, а не имитация подключения.
  const runProbe = useCallback(async (id: string, restart = false, force = false, name?: string) => {
    // Одиночный полёт на сервер: второй тап до рендера не шлёт параллельный
    // initialize, а принудительная проверка после restart/load вытесняет старую.
    if (!force && probeActive.current[id] === probeSeq.current[id] && probeSeq.current[id] !== undefined) return;
    // Пока переключатель в полёте, ручная проверка не должна стартовать:
    // её результат иначе перезапишет состояние выключенного сервера.
    if (!force && toggleBusy.current.has(id)) return;
    const seq = (probeSeq.current[id] ?? 0) + 1;
    probeSeq.current[id] = seq;
    probeActive.current[id] = seq;
    setMcpProbe((prev) => ({ ...prev, [id]: { state: "checking" } }));
    if (restart) mcpRestart(id);
    let res: Awaited<ReturnType<typeof mcpTools>>;
    try {
      res = await mcpTools(id, restart ? { fresh: true } : { verify: true });
    } finally {
      if (probeActive.current[id] === seq) delete probeActive.current[id];
    }
    if (!mountedRef.current || probeSeq.current[id] !== seq) return;
    setMcpProbe((prev) => ({
      ...prev,
      [id]: res.ok
        ? { state: "ok", tools: res.tools.length, at: Date.now() }
        : { state: "error", message: res.message, at: Date.now() },
    }));
    // accessibilityLiveRegion работает только на Android; на iOS озвучиваем итог
    // явно и только когда открыт отдел MCP (фоновые mount-проверки не перебивают чтение).
    if (Platform.OS === "ios" && mcpVisibleRef.current) {
      const detail = res.ok ? res.message : redactSecrets(res.message);
      const short = detail.length > 160 ? `${detail.slice(0, 160)}…` : detail;
      const spoken = res.ok ? short : `${name ? `${name}: ` : ""}${short}`;
      AccessibilityInfo.announceForAccessibility(spoken);
    }
  }, []);

  // Источник правды — core/connectors: те же серверы и вебхуки видит агент.
  // probeIds="all" — фоновая проверка всех включённых HTTP; [] — без перепроверки
  // (вебхуки/удаление не дёргают чужие серверы); [id] — проверить только изменённый.
  const load = useCallback(async (probeIds: string[] | "all" = []) => {
    const seq = ++loadSeq.current;
    if (probeIds === "all") pendingProbes.current.all = true;
    else for (const id of probeIds) pendingProbes.current.ids.add(id);
    const [servers, hooks] = await Promise.all([listMcpServers(), listWebhooks()]);
    if (!mountedRef.current || seq !== loadSeq.current) return;
    const nextMcp: Mcp[] = servers.map((s) => {
      const ui = toUiMcp([s])[0];
      return {
        id: s.id,
        name: s.name,
        target: ui?.target ?? "",
        transport: s.transport,
        enabled: s.enabled,
      };
    });
    setMcp(nextMcp);
    setWh(toUiWebhooks(hooks).map((w) => ({ id: w.id, name: w.name, events: w.events ?? "" })));
    // Удалённые серверы больше не держим в seq/busy — иначе утечка записей.
    const present = new Set(nextMcp.map((m) => m.id));
    for (const oldId of Array.from(knownMcpIds.current)) {
      if (!present.has(oldId)) {
        probeSeq.current[oldId] = (probeSeq.current[oldId] ?? 0) + 1;
        delete probeSeq.current[oldId];
        delete probeActive.current[oldId];
        toggleBusy.current.delete(oldId);
      }
    }
    knownMcpIds.current = present;
    setMcpProbe((prev) => {
      const nextProbe: Record<string, McpProbe> = {};
      for (const m of nextMcp) {
        const old = prev[m.id];
        if (!m.enabled) nextProbe[m.id] = { state: "off" };
        else if (m.transport !== "http") nextProbe[m.id] = { state: "local" };
        else if (!old || old.state === "off" || old.state === "local") {
          nextProbe[m.id] = { state: "idle" };
        } else if (old.state === "checking") {
          const active = probeActive.current[m.id] !== undefined && probeActive.current[m.id] === probeSeq.current[m.id];
          nextProbe[m.id] = active ? old : { state: "idle" };
        } else nextProbe[m.id] = old; // успешный/ошибочный статус неизменённого сервера сохраняем
      }
      return nextProbe;
    });
    setMcpLoaded(true);
    const pending = pendingProbes.current;
    pendingProbes.current = { all: false, ids: new Set() };
    const wanted = pending.all ? nextMcp.map((m) => m.id) : nextMcp.map((m) => m.id).filter((id) => pending.ids.has(id));
    for (const id of wanted) {
      const m = nextMcp.find((x) => x.id === id);
      if (m && m.enabled && m.transport === "http") void runProbe(id, false, true, m.name);
    }
  }, [runProbe]);
  useEffect(() => { void load("all"); }, [load]);

  const addMcp = useCallback(async () => {
    const name = mcpDraft.name.trim();
    const target = mcpDraft.target.trim();
    if (!name || !target || mcpAddBusy.current) return;
    mcpAddBusy.current = true;
    if (mountedRef.current) setMcpAdding(true);
    try {
      const isUrl = /^https?:\/\//i.test(target);
      const created = await addMcpServer({
        name,
        transport: isUrl ? "http" : "stdio",
        url: isUrl ? target : undefined,
        command: isUrl ? undefined : target,
      });
      if (!mountedRef.current) return;
      setMcpDraft({ name: "", target: "" });
      await load([created.id]);
    } finally {
      mcpAddBusy.current = false;
      if (mountedRef.current) setMcpAdding(false);
    }
  }, [mcpDraft, load]);

  const delMcp = useCallback(async (id: string) => {
    probeSeq.current[id] = (probeSeq.current[id] ?? 0) + 1;
    delete probeActive.current[id];
    toggleBusy.current.delete(id);
    const release = suspendMcp();
    try {
      await removeMcpServer(id);
    } finally {
      release();
    }
    await load([]);
  }, [load]);

  const toggleMcp = useCallback(async (id: string, enabled: boolean) => {
    if (toggleBusy.current.has(id)) return;
    toggleBusy.current.add(id);
    setTogglePending((prev) => ({ ...prev, [id]: true }));
    probeSeq.current[id] = (probeSeq.current[id] ?? 0) + 1;
    delete probeActive.current[id];
    try {
      const release = enabled ? null : suspendMcp();
      try {
        await setMcpEnabled(id, enabled);
      } finally {
        release?.();
      }
      await load(enabled ? [id] : []);
    } finally {
      toggleBusy.current.delete(id);
      if (mountedRef.current) {
        setTogglePending((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    }
  }, [load]);

  const addWh = useCallback(async () => {
    const name = whDraft.name.trim();
    if (!name) return;
    await addWebhook({
      name,
      events: whDraft.events.trim() || "*",
      prompt: "",
      deliver: "origin",
    });
    setWhDraft({ name: "", events: "" });
    await load([]);
  }, [whDraft, load]);

  const delWh = useCallback(async (id: string) => {
    await removeWebhook(id);
    await load([]);
  }, [load]);

  const input = {
    borderWidth: 1, borderColor: theme.border, borderRadius: 10,
    backgroundColor: theme.surface2, color: theme.text, fontSize: 13,
    paddingHorizontal: 12, paddingVertical: 9,
  };
  const synced = !!state.token && !!state.profile;
  const tgName = state.profile?.username ? `@${state.profile.username}` : "—";
  mcpVisibleRef.current = isFocused && dept === "mcp";

  const depts: (DeptDef & { key: DeptKey })[] = [
    { key: "messengers", title: t("dept_messengers"), sub: synced ? tgName : t("not_connected"), icon: "chat" },
    { key: "mcp", title: t("conn_mcp"), sub: `${mcp.length}`, icon: "box" },
    { key: "webhooks", title: t("conn_webhooks"), sub: `${wh.length}`, icon: "link" },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 16, paddingBottom: 10, flexDirection: "row", alignItems: "center" }}>
        {dept !== null && (
          <Pressable
            onPress={() => setDept(null)}
            hitSlop={10}
            style={{ marginRight: 10 }}
            accessibilityLabel="К отделам"
          >
            <AppIcon name="arrow-left" size={22} color={theme.text} />
          </Pressable>
        )}
        <View>
          <Text numberOfLines={1} style={{ color: theme.text, fontSize: 22, fontWeight: "700", letterSpacing: -0.3 }}>
            {dept ? depts.find((d) => d.key === dept)?.title ?? t("connectors_title") : t("connectors_title")}
          </Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32 }} keyboardShouldPersistTaps="handled">
        {/* корень — только список отделов */}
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

        {/* ── Мессенджеры ── */}
        {dept === "messengers" && (
          <View style={{ padding: 14, borderRadius: 20, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: synced ? theme.ok : theme.mute }} />
              <Text style={{ flex: 1, color: theme.text, fontSize: 13.5, fontWeight: "600" }}>Telegram</Text>
              <Text style={{ color: synced ? theme.ok : theme.dim, fontSize: 11.5 }}>{synced ? `${t("connected")} · ${tgName}` : t("not_connected")}</Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.mute }} />
              <Text style={{ flex: 1, color: theme.text, fontSize: 13.5, fontWeight: "600" }}>Discord</Text>
              <Text style={{ color: theme.dim, fontSize: 11.5 }}>{t("soon")}</Text>
            </View>
          </View>
        )}

        {/* ── MCP-серверы ── */}
        {dept === "mcp" && (
          <View style={{ padding: 14, borderRadius: 20, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
            {mcp.length === 0 ? (
              <Text style={{ color: theme.dim, fontSize: 12.5, marginBottom: 8 }}>{mcpLoaded ? t("mcp_empty") : t("mcp_loading")}</Text>
            ) : mcp.map((m, idx) => {
              const p = mcpProbe[m.id] ?? initialProbe(m);
              const statusColor =
                p.state === "ok" ? theme.ok :
                p.state === "error" ? theme.danger :
                p.state === "checking" ? theme.accentHi :
                theme.mute;
              const statusText =
                p.state === "ok" ? t(p.tools === 1 ? "mcp_tools_count_one" : "mcp_tools_count_many", { n: p.tools }) :
                p.state === "error" ? redactSecrets(p.message) :
                p.state === "checking" ? t("mcp_checking") :
                p.state === "off" ? t("mcp_off") :
                p.state === "local" ? t("mcp_local") : t("mcp_idle");
              const checking = p.state === "checking";
              const rowBusy = checking || !!togglePending[m.id] || toggleBusy.current.has(m.id);
              return (
                <View key={m.id} style={{ paddingVertical: 9, gap: 6, borderBottomWidth: idx < mcp.length - 1 ? 1 : 0, borderBottomColor: theme.border }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: statusColor }} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600" }}>{m.name}</Text>
                      <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 10.5, fontFamily: fonts.mono }}>{redactSecrets(m.target) || "—"}</Text>
                    </View>
                    <Toggle
                      value={m.enabled}
                      onChange={(v) => {
                        if (togglePending[m.id] || toggleBusy.current.has(m.id)) return;
                        void toggleMcp(m.id, v);
                      }}
                      disabled={!!togglePending[m.id]}
                      theme={theme}
                      accessibilityLabel={m.name}
                    />
                  </View>
                  <View style={{ gap: 4, paddingLeft: 16 }}>
                    <Text
                      numberOfLines={p.state === "error" ? undefined : 3}
                      accessibilityLiveRegion="polite"
                      accessibilityLabel={`${m.name}: ${statusText}`}
                      style={{
                        color: p.state === "ok" ? theme.ok : p.state === "error" ? theme.danger : theme.dim,
                        fontSize: 11.5,
                        lineHeight: 15,
                        minHeight: 45,
                      }}
                    >
                      {statusText}
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", rowGap: 4, columnGap: 10 }}>
                      {m.enabled && m.transport === "http" ? (
                        <>
                          <Pressable
                            onPress={() => { if (!rowBusy) void runProbe(m.id, false, false, m.name); }}
                            disabled={rowBusy}
                            hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
                            style={{ minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center" }}
                            accessibilityRole="button"
                            accessibilityState={{ disabled: rowBusy }}
                            accessibilityLabel={`${t("mcp_check")}: ${m.name}`}
                          >
                            <Text style={{ color: rowBusy ? theme.mute : theme.text, fontSize: 12, fontWeight: "600" }}>{checking ? t("mcp_checking") : t("mcp_check")}</Text>
                          </Pressable>
                          <Pressable
                            onPress={() => { if (!rowBusy) void runProbe(m.id, true, false, m.name); }}
                            disabled={rowBusy}
                            hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
                            style={{ minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center" }}
                            accessibilityRole="button"
                            accessibilityState={{ disabled: rowBusy }}
                            accessibilityLabel={`${t("mcp_restart")}: ${m.name}`}
                          >
                            <Text style={{ color: rowBusy ? theme.mute : theme.text, fontSize: 12, fontWeight: "600" }}>{t("mcp_restart")}</Text>
                          </Pressable>
                        </>
                      ) : null}
                      <Pressable
                        onPress={() => confirmDangerous(
                          t("mcp_delete_confirm"),
                          `${m.name}\n\n${redactSecrets(m.target)}`,
                          () => delMcp(m.id),
                          t("delete"),
                          t("cancel"),
                        )}
                        hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
                        style={{ padding: 2, minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center" }}
                        accessibilityRole="button"
                        accessibilityLabel={`${t("mcp_delete")}: ${m.name}`}
                      >
                        <AppIcon name="delete" size={16} color={theme.danger} />
                      </Pressable>
                    </View>
                  </View>
                </View>
              );
            })}
            {mcp.length > 0 ? (
              <Text style={{ color: theme.mute, fontSize: 11, lineHeight: 15, marginTop: 8 }}>
                {t("mcp_hint")}
              </Text>
            ) : null}
            <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 8 }} />
            <TextInput value={mcpDraft.name} onChangeText={(v) => setMcpDraft({ ...mcpDraft, name: v })} placeholder={t("mcp_name_ph")} placeholderTextColor={theme.mute} autoCapitalize="none" style={input} />
            <View style={{ height: 6 }} />
            <TextInput value={mcpDraft.target} onChangeText={(v) => setMcpDraft({ ...mcpDraft, target: v })} placeholder={t("mcp_cmd_ph")} placeholderTextColor={theme.mute} autoCapitalize="none" style={[input, { fontFamily: fonts.mono }]} />
            <View style={{ height: 8 }} />
            <Button title={t("create")} variant="primary" onPress={addMcp} disabled={mcpAdding || !mcpDraft.name.trim() || !mcpDraft.target.trim()} />
          </View>
        )}

        {/* ── Вебхуки ── */}
        {dept === "webhooks" && (
          <View style={{ padding: 14, borderRadius: 20, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
            {wh.length === 0 ? (
              <Text style={{ color: theme.dim, fontSize: 12.5, marginBottom: 8 }}>
                Подписок нет. Вебхук — это входящий адрес: запрос с него запускает агента.
              </Text>
            ) : wh.map((w) => (
              <View key={w.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 7 }}>
                <AppIcon name="link" size={17} color={theme.accentHi} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600" }}>{w.name}</Text>
                  {w.events ? <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 10.5, fontFamily: fonts.mono }}>{w.events}</Text> : null}
                </View>
                <Pressable onPress={() => confirmDangerous("Удалить вебхук?", `${w.name}`, () => delWh(w.id))} hitSlop={8} style={{ padding: 4 }}>
                  <AppIcon name="delete" size={17} color={theme.danger} />
                </Pressable>
              </View>
            ))}
            <Text style={{ color: theme.mute, fontSize: 11.5, lineHeight: 16, marginTop: 6 }}>
              Адрес подписки хранится здесь, но принимать входящие запросы с телефона нельзя — нужен сервер. Пока это журнал адресов, а не живой приём.
            </Text>
            <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 8 }} />
            <TextInput value={whDraft.name} onChangeText={(v) => setWhDraft({ ...whDraft, name: v })} placeholder={t("mcp_name_ph")} placeholderTextColor={theme.mute} autoCapitalize="none" style={input} />
            <View style={{ height: 6 }} />
            <TextInput value={whDraft.events} onChangeText={(v) => setWhDraft({ ...whDraft, events: v })} placeholder={t("wh_events_ph")} placeholderTextColor={theme.mute} autoCapitalize="none" style={[input, { fontFamily: fonts.mono }]} />
            <View style={{ height: 8 }} />
            <Button title={t("create")} variant="primary" onPress={addWh} disabled={!whDraft.name.trim()} />
          </View>
        )}
      </ScrollView>
    </View>
  );
}
