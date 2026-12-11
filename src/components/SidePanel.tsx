/**
 * SidePanel — постоянная боковая панель планшета. Не открывается и не
 * закрывается: открывать нечего, окно чата всегда рядом с ней. Поэтому нет
 * ни анимации ширины, ни перестройки текста.
 *
 * Одна сетка: иконки в колонке 16…56, подписи рядом.
 */
import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppIcon } from "../design-system/components/AppIcon";
import { useApp } from "../store/AppStore";

const NAV = [
  { key: "Чаты", icon: "chat", route: "Main" },
  { key: "Проекты", icon: "folder", route: "Vibe" },
  { key: "Агенты", icon: "account", route: "Agents" },
  { key: "Терминал", icon: "terminal", route: "Terminal" },
  { key: "Коннекторы", icon: "link", route: "Connectors" },
  { key: "Хранилище", icon: "box", route: "Storage" },
  { key: "Настройки", icon: "settings", route: "Settings" },
] as const;

export function SidePanel({ current, onNavigate }: { current: string; onNavigate: (route: string) => void }) {
  const { theme, state, t, newSession, setActive } = useApp();
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...state.sessions]
      .sort((a, b) => {
        if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      })
      .filter((s) => !q || s.name.toLowerCase().includes(q));
  }, [state.sessions, search]);
  const chats = list.filter((s) => !s.cron);
  const crons = list.filter((s) => !!s.cron);

  const row = (icon: any, title: string, onPress: () => void, active = false) => (
    <Pressable
      key={title}
      onPress={onPress}
      style={({ pressed }) => ({
        height: 46,
        paddingHorizontal: 16,
        flexDirection: "row",
        alignItems: "center",
        opacity: pressed ? 0.55 : 1,
      })}
      accessibilityLabel={title}
    >
      <View style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
        <AppIcon name={icon} color={active ? theme.text : theme.dim} size={20} />
      </View>
      <Text
        numberOfLines={1}
        style={{ color: active ? theme.text : theme.dim, fontSize: 14.5, marginLeft: 8, fontWeight: active ? "600" : "400" }}
      >
        {title}
      </Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1, paddingTop: insets.top + 12 }}>
      <Pressable
        onPress={() => {
          const id = newSession();
          setActive(id);
          onNavigate("Main");
        }}
        accessibilityLabel={t("newSession")}
        style={({ pressed }) => ({
          marginHorizontal: 16,
          height: 44,
          borderRadius: 22,
          backgroundColor: theme.text,
          flexDirection: "row",
          alignItems: "center",
          opacity: pressed ? 0.9 : 1,
        })}
      >
        <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <AppIcon name="plus" color={theme.bg} size={19} strokeWidth={2.2} />
        </View>
        <Text numberOfLines={1} style={{ color: theme.bg, fontSize: 14.5, fontWeight: "600" }}>
          {t("newSession")}
        </Text>
      </Pressable>

      <View style={{ marginTop: 10 }}>
        {NAV.map((n) => row(n.icon, n.key, () => onNavigate(n.route), current === n.route))}
      </View>

      <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 10, marginHorizontal: 16 }} />

      <View style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingLeft: 26, paddingRight: 14, height: 36 }}>
        <AppIcon name="search" color={theme.dim} size={17} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Поиск по чатам"
          placeholderTextColor={theme.mute}
          style={{ flex: 1, fontSize: 14, color: theme.text, paddingVertical: 2 }}
        />
      </View>

      <ScrollView
        bounces={false}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
      >
        {[
          { key: "chats", title: "", list: chats },
          { key: "cron", title: "Кроны", list: crons },
        ].map((section) => (
          <View key={section.key}>
            {!!section.title && !!section.list.length && (
              <Text
                style={{
                  color: theme.mute,
                  fontSize: 10.5,
                  fontWeight: "600",
                  letterSpacing: 0.9,
                  textTransform: "uppercase",
                  paddingHorizontal: 20,
                  paddingTop: 12,
                  paddingBottom: 2,
                }}
              >
                {section.title}
              </Text>
            )}
            {section.list.map((s) => {
              const on = s.id === state.activeSessionId;
              const live = !!(s.messages[s.messages.length - 1] as any)?.streaming;
              return (
                <Pressable
                  key={s.id}
                  onPress={() => {
                    setActive(s.id);
                    onNavigate("Main");
                  }}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    minHeight: 38,
                    paddingLeft: 26,
                    paddingRight: 14,
                    opacity: pressed ? 0.55 : 1,
                  })}
                >
                  {!!s.pinned && <AppIcon name="pin" color={theme.dim} size={13} />}
                  {!!s.cron && <AppIcon name="clock" color={theme.mute} size={13} />}
                  {live && <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: theme.text }} />}
                  <Text
                    numberOfLines={1}
                    style={{ flex: 1, color: on ? theme.text : theme.dim, fontSize: 14, fontWeight: on ? "600" : "400" }}
                  >
                    {s.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
