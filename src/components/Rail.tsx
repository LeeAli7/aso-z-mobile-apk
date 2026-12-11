/**
 * Rail — свёрнутая боковая панель. Всегда в этом виде: открывать её нечем,
 * потому что список сессий теперь живёт отдельным окном справа.
 *
 * Когда окно сессий открыто, кнопка «новый чат» уезжает (она есть внутри окна),
 * а иконки подтягиваются вверх — одним shared value, без ре-рендеров.
 */
import React from "react";
import { Pressable, View } from "react-native";
import Animated, { SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppIcon } from "../design-system/components/AppIcon";
import { useApp } from "../store/AppStore";

const NAV = [
  { key: "chats", icon: "chat", route: "Main", label: "Чаты" },
  { key: "projects", icon: "folder", route: "Vibe", label: "Проекты" },
  { key: "agents", icon: "account", route: "Agents", label: "Агенты" },
  { key: "terminal", icon: "terminal", route: "Terminal", label: "Терминал" },
  { key: "connectors", icon: "link", route: "Connectors", label: "Коннекторы" },
  { key: "storage", icon: "box", route: "Storage", label: "Хранилище" },
] as const;

/** 44 кнопки + 26 отступ — ровно столько освобождается, когда плюс уезжает */
const LIFT = 70;

export function Rail({
  p,
  width,
  current,
  onNavigate,
  onNewChat,
}: {
  p: SharedValue<number>;
  width: number;
  current: string;
  onNavigate: (r: string) => void;
  onNewChat: () => void;
}) {
  const { theme } = useApp();
  const insets = useSafeAreaInsets();

  const plusStyle = useAnimatedStyle(() => ({
    opacity: 1 - p.value,
    transform: [{ scale: 1 - 0.08 * p.value }],
  }));
  const navStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -LIFT * p.value }],
  }));

  return (
    <View style={{ width, paddingTop: insets.top + 14, paddingBottom: insets.bottom + 10, alignItems: "center" }}>
      <Animated.View style={plusStyle} pointerEvents="box-none">
        <Pressable
          onPress={onNewChat}
          accessibilityLabel="Новый чат"
          style={({ pressed }) => ({
            width: 44, height: 44, borderRadius: 22,
            backgroundColor: theme.text,
            alignItems: "center", justifyContent: "center",
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <AppIcon name="plus" color={theme.bg} size={19} strokeWidth={2.2} />
        </Pressable>
      </Animated.View>

      <Animated.View style={[{ marginTop: 26, alignItems: "center" }, navStyle]}>
        {NAV.map((n) => {
          const on = current === n.route;
          return (
            <Pressable
              key={n.key}
              onPress={() => onNavigate(n.route)}
              accessibilityLabel={n.label}
              style={({ pressed }) => ({
                width: 48, height: 48, borderRadius: 14,
                marginVertical: 3,
                alignItems: "center", justifyContent: "center",
                backgroundColor: on ? "rgba(255,255,255,0.07)" : "transparent",
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <AppIcon name={n.icon as any} color={on ? theme.text : theme.mute} size={21} strokeWidth={on ? 2 : 1.9} />
            </Pressable>
          );
        })}
      </Animated.View>

      <View style={{ marginTop: "auto", alignItems: "center" }}>
        <Pressable
          onPress={() => onNavigate("Settings")}
          accessibilityLabel="Настройки"
          style={({ pressed }) => ({
            width: 48, height: 48, borderRadius: 14,
            alignItems: "center", justifyContent: "center",
            backgroundColor: current === "Settings" ? "rgba(255,255,255,0.07)" : "transparent",
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <AppIcon name="settings" color={current === "Settings" ? theme.text : theme.mute} size={21} strokeWidth={1.9} />
        </Pressable>
      </View>
    </View>
  );
}
