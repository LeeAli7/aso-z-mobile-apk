/**
 * Rail — свёрнутая боковая панель. Всегда в этом виде: открывать её нечем,
 * потому что список сессий теперь живёт отдельным окном справа.
 *
 * Когда окно сессий открыто, кнопка «новый чат» уезжает (она есть внутри окна),
 * а иконки подтягиваются вверх — одним shared value, без ре-рендеров.
 */
import React, { useEffect } from "react";
import { Pressable, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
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

/** насколько иконки поднимаются, когда белой кнопки нет на экране */
const LIFT = 52;

export function Rail({
  width,
  current,
  onNavigate,
  onNewChat,
  lifted = false,
}: {
  /** кнопки новой сессии на экране нет (окно сессий открыто или это не чаты) */
  width: number;
  current: string;
  onNavigate: (r: string) => void;
  onNewChat: () => void;
  lifted?: boolean;
}) {
  const { theme } = useApp();
  const insets = useSafeAreaInsets();

  // 0 — кнопка на месте, 1 — её нет: иконки уезжают на её место
  const lift = useSharedValue(lifted ? 1 : 0);
  useEffect(() => {
    lift.value = withTiming(lifted ? 1 : 0, {
      duration: 260,
      easing: Easing.bezier(0.22, 0.68, 0.2, 1),
    });
  }, [lifted, lift]);

  const navStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -LIFT * lift.value }],
  }));
  // отступ под белой кнопкой схлопывается вместе с ней
  const spacerStyle = useAnimatedStyle(() => ({
    height: 44 * (1 - lift.value),
  }));

  return (
    <View style={{ width, paddingTop: insets.top + 14, paddingBottom: insets.bottom + 10, alignItems: "center" }}>
      {/* место под белую кнопку: она живёт отдельным слоем и уезжает
          в окно сессий, поэтому здесь только держим отступ */}
      <Animated.View style={[{ width: 44 }, spacerStyle]} pointerEvents="none" />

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
