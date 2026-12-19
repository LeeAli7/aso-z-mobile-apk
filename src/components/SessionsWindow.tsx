/**
 * Окно сессий — отдельное окно слева от чата. Внутри свои «Новый чат» и поиск,
 * поэтому в рельсе кнопка плюса больше не нужна, когда окно открыто.
 */
import React, { useMemo, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppIcon } from "../design-system/components/AppIcon";
import { ApertureSpin } from "../design-system/components/ApertureMark";
import { SearchFab } from "./SearchFab";
import { useApp } from "../store/AppStore";
import { getSessionRunsVersion, isSessionRunActive, subscribeSessionRuns } from "../core/sessionRuns";
import { getPendingApprovals, subscribeApprovals } from "../core/approvals";

export function SessionsWindow({ onPicked }: { onPicked: () => void }) {
  const { theme, state, t, newSession, setActive, dispatch, deleteSession } = useApp();
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState("");
  // статус строки — из общего реестра ходов, а не из messages[].streaming
  useSyncExternalStore(subscribeSessionRuns, getSessionRunsVersion, getSessionRunsVersion);
  const pendingApprovals = useSyncExternalStore(subscribeApprovals, getPendingApprovals, getPendingApprovals);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return [...state.sessions]
      .sort((a, b) => {
        if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      })
      .filter((x) => !s || (x.name ?? "").toLowerCase().includes(s));
  }, [state.sessions, q]);

  const [boxW, setBoxW] = useState(0);

  const chats = list.filter((s) => !s.cron);
  const crons = list.filter((s) => !!s.cron);

  const pick = (id: string) => {
    setActive(id);
    onPicked();
  };

  // Долгое нажатие — те же действия, что раньше были в шторке: закрепить,
  // переименовать (правка прямо в строке), удалить с подтверждением.
  const menu = (s: { id: string; name: string; pinned?: boolean }) => {
    Alert.alert(s.name, undefined, [
      {
        text: s.pinned ? "Открепить" : "Закрепить",
        onPress: () => dispatch({ type: "UPDATE_SESSION", sessionId: s.id, patch: { pinned: !s.pinned } }),
      },
      { text: "Переименовать", onPress: () => setRenaming({ id: s.id, value: s.name }) },
      {
        text: "Удалить",
        style: "destructive",
        onPress: () =>
          Alert.alert("Удалить сессию?", s.name, [
            { text: "Отмена", style: "cancel" },
            { text: "Удалить", style: "destructive", onPress: () => deleteSession(s.id) },
          ]),
      },
      { text: "Отмена", style: "cancel" },
    ]);
  };

  const commitRename = () => {
    if (!renaming) return;
    const name = renaming.value.trim();
    if (name) dispatch({ type: "UPDATE_SESSION", sessionId: renaming.id, patch: { name, titleEdited: true } });
    setRenaming(null);
  };

  return (
    <View onLayout={(e) => setBoxW(e.nativeEvent.layout.width)} style={{ flex: 1, paddingTop: insets.top > 0 ? Math.max(6, insets.top - 8) : 10 }}>
      {/* шапку занимает белая кнопка «Новая сессия», которая приезжает сюда из рельсы */}
      <View style={{ height: 54 }} />

      <ScrollView bounces={false} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 78 }}>
        {[
          { key: "chats", title: "", rows: chats },
          { key: "cron", title: "Кроны", rows: crons },
        ].map((sec) => (
          <View key={sec.key}>
            {!!sec.title && !!sec.rows.length && (
              <Text style={{
                color: theme.mute, fontSize: 9.5, fontWeight: "600", letterSpacing: 1.2,
                textTransform: "uppercase", paddingHorizontal: 18, paddingTop: 10, paddingBottom: 3,
              }}>{sec.title}</Text>
            )}
            {sec.rows.map((s) => {
              const on = s.id === state.activeSessionId;
              const live = isSessionRunActive(s.id);
              return (
                <Pressable
                  key={s.id}
                  onPress={() => pick(s.id)}
                  onLongPress={() => menu(s)}
                  delayLongPress={320}
                  style={({ pressed }) => ({
                    height: 40, marginHorizontal: 8, marginVertical: 1, borderRadius: 11,
                    paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 8,
                    backgroundColor: on ? "rgba(255,255,255,0.06)" : "transparent",
                    opacity: pressed ? 0.6 : 1,
                  })}
                >
                  {!!s.pinned && <AppIcon name="pin" color={theme.dim} size={13} />}
                  {live && <ApertureSpin size={13} color={theme.text} cycle={1080} min={0.14} />}
                  {renaming?.id === s.id ? (
                    <TextInput
                      value={renaming.value}
                      onChangeText={(v) => setRenaming({ id: s.id, value: v })}
                      onSubmitEditing={commitRename}
                      onBlur={commitRename}
                      autoFocus
                      selectTextOnFocus
                      style={{ flex: 1, fontSize: 13.8, color: theme.text, paddingVertical: 0 }}
                    />
                  ) : (
                    <Text numberOfLines={1} style={{
                      flex: 1, fontSize: 13.8,
                      color: on ? theme.text : theme.dim,
                      fontWeight: on ? "600" : "400",
                    }}>{s.name}</Text>
                  )}
                  {pendingApprovals.some((p) => p.sessionId === s.id) && (
                    <View
                      accessibilityLabel={t("approval_badge")}
                      style={{
                        flexDirection: "row", alignItems: "center", gap: 4,
                        height: 19, paddingHorizontal: 6, borderRadius: 10,
                        borderWidth: 1, borderColor: theme.danger,
                      }}
                    >
                      <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: theme.danger }} />
                      <Text style={{ color: theme.danger, fontSize: 10, fontWeight: "600" }}>
                        {t("approval_badge_short")}
                      </Text>
                    </View>
                  )}
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>

      <SearchFab boxW={boxW} value={q} onChange={setQ} />
    </View>
  );
}
