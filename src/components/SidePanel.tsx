/**
 * SidePanel — боковая панель планшета. Живёт ВНЕ навигатора: чат и остальные
 * экраны открываются в окне справа, а панель остаётся на месте всегда.
 *
 * Геометрия фиксирована: иконки стоят в колонке 16…60 и не двигаются ни при
 * раскрытии, ни при сворачивании — меняется только ширина (обрезка) и
 * прозрачность подписей. Шириной управляет Shell (жест по ручке окна).
 */
import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import Animated, { SharedValue, useAnimatedStyle } from "react-native-reanimated";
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

export function SidePanel({
  w,
  progress,
  collapsed,
  current,
  onToggle,
  onNavigate,
}: {
  /** ширина панели в пикселях — общая с окном чата */
  w: SharedValue<number>;
  /** 0 — свёрнута, 1 — раскрыта */
  progress: SharedValue<number>;
  collapsed: boolean;
  current: string;
  onToggle: () => void;
  onNavigate: (route: string) => void;
}) {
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

  const pillW = useAnimatedStyle(() => ({ width: Math.max(44, w.value - 32) }));
  const label = useAnimatedStyle(() => ({ opacity: progress.value }));
  const chev = useAnimatedStyle(() => ({ transform: [{ rotate: `${progress.value * 180}deg` }] }));

  const row = (icon: any, title: string, onPress: () => void, active = false) => (
    <Pressable
      key={title}
      onPress={onPress}
      style={({ pressed }) => ({
        height: 48,
        paddingHorizontal: 16,
        flexDirection: "row",
        alignItems: "center",
        opacity: pressed ? 0.55 : 1,
      })}
      accessibilityLabel={title}
    >
      <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <AppIcon name={icon} color={active ? theme.text : theme.dim} size={21} />
      </View>
      <Animated.View style={label}>
        <Text
          numberOfLines={1}
          style={{ color: active ? theme.text : theme.dim, fontSize: 15, marginLeft: 8, fontWeight: active ? "600" : "400" }}
        >
          {title}
        </Text>
      </Animated.View>
    </Pressable>
  );

  return (
    <View style={{ flex: 1, paddingTop: insets.top + 10 }}>
      {/* одна кнопка на всё: и раскрывает, и сворачивает */}
      <Pressable
        onPress={onToggle}
        style={({ pressed }) => ({
          width: 44,
          height: 44,
          marginLeft: 16,
          alignItems: "center",
          justifyContent: "center",
          opacity: pressed ? 0.5 : 1,
        })}
        accessibilityLabel={collapsed ? "Развернуть панель" : "Свернуть панель"}
      >
        <Animated.View style={chev}>
          <AppIcon name="chevron-right" color={theme.text} size={19} />
        </Animated.View>
      </Pressable>

      {/* белая капсула: растёт вправо, плюс стоит на месте */}
      <Pressable
        onPress={() => {
          const id = newSession();
          setActive(id);
          onNavigate("Main");
        }}
        accessibilityLabel={t("newSession")}
        style={({ pressed }) => ({ marginTop: 14, marginLeft: 16, opacity: pressed ? 0.9 : 1 })}
      >
        <Animated.View
          style={[
            pillW,
            { height: 44, borderRadius: 22, backgroundColor: theme.text, flexDirection: "row", alignItems: "center" },
          ]}
        >
          <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
            <AppIcon name="plus" color={theme.bg} size={20} strokeWidth={2.2} />
          </View>
          <Animated.View style={label}>
            <Text numberOfLines={1} style={{ color: theme.bg, fontSize: 15, fontWeight: "600", marginLeft: 2 }}>
              {t("newSession")}
            </Text>
          </Animated.View>
        </Animated.View>
      </Pressable>

      <View style={{ marginTop: 14 }}>
        {NAV.map((n) => row(n.icon, n.key, () => onNavigate(n.route), current === n.route))}
      </View>

      <View style={{ height: 1, backgroundColor: theme.border, marginVertical: 10, marginLeft: 16 }} />

      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 26, paddingRight: 14, height: 38 }}>
        <AppIcon name="search" color={theme.dim} size={18} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Поиск"
          placeholderTextColor={theme.dim}
          style={{ flex: 1, fontSize: 14.5, color: theme.text, paddingVertical: 2 }}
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
                  fontSize: 11,
                  fontWeight: "600",
                  letterSpacing: 0.8,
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
                    style={{ flex: 1, color: on ? theme.text : theme.dim, fontSize: 14.5, fontWeight: on ? "600" : "400" }}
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
