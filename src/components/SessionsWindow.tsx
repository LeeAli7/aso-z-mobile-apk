/**
 * Окно сессий — отдельное окно слева от чата. Внутри свои «Новый чат» и поиск,
 * поэтому в рельсе кнопка плюса больше не нужна, когда окно открыто.
 */
import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppIcon } from "../design-system/components/AppIcon";
import { useApp } from "../store/AppStore";

export function SessionsWindow({ onPicked }: { onPicked: () => void }) {
  const { theme, state, t, newSession, setActive } = useApp();
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState("");

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return [...state.sessions]
      .sort((a, b) => {
        if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      })
      .filter((x) => !s || x.name.toLowerCase().includes(s));
  }, [state.sessions, q]);

  const chats = list.filter((s) => !s.cron);
  const crons = list.filter((s) => !!s.cron);

  const pick = (id: string) => {
    setActive(id);
    onPicked();
  };

  return (
    <View style={{ flex: 1, paddingTop: insets.top > 0 ? Math.max(6, insets.top - 8) : 10 }}>
      <View style={{ height: 54, flexDirection: "row", alignItems: "center", paddingLeft: 18, paddingRight: 12 }}>
        <Text style={{ flex: 1, color: theme.text, fontSize: 15, fontWeight: "600" }}>{t("sessions")}</Text>
        <Pressable
          onPress={() => {
            const id = newSession();
            setActive(id);
            onPicked();
          }}
          accessibilityLabel={t("newSession")}
          style={({ pressed }) => ({
            width: 34, height: 34, borderRadius: 17,
            backgroundColor: "rgba(255,255,255,0.06)",
            alignItems: "center", justifyContent: "center",
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <AppIcon name="plus" color={theme.text} size={16} strokeWidth={2.1} />
        </Pressable>
      </View>

      <View style={{
        height: 32, marginHorizontal: 14, marginBottom: 4, borderRadius: 10,
        backgroundColor: "rgba(255,255,255,0.05)",
        flexDirection: "row", alignItems: "center", paddingHorizontal: 10, gap: 8,
      }}>
        <AppIcon name="search" color={theme.mute} size={15} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Поиск"
          placeholderTextColor={theme.mute}
          style={{ flex: 1, fontSize: 13, color: theme.text, paddingVertical: 2 }}
        />
      </View>

      <ScrollView bounces={false} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 10 }}>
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
              const live = !!(s.messages[s.messages.length - 1] as any)?.streaming;
              return (
                <Pressable
                  key={s.id}
                  onPress={() => pick(s.id)}
                  style={({ pressed }) => ({
                    height: 40, marginHorizontal: 8, marginVertical: 1, borderRadius: 11,
                    paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 8,
                    backgroundColor: on ? "rgba(255,255,255,0.06)" : "transparent",
                    opacity: pressed ? 0.6 : 1,
                  })}
                >
                  {!!s.pinned && <AppIcon name="pin" color={theme.dim} size={13} />}
                  {live && <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: theme.text }} />}
                  <Text numberOfLines={1} style={{
                    flex: 1, fontSize: 13.8,
                    color: on ? theme.text : theme.dim,
                    fontWeight: on ? "600" : "400",
                  }}>{s.name}</Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
