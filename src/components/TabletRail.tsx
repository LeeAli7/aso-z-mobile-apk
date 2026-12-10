/**
 * TabletRail — постоянная панель слева на планшете.
 *
 * Телефон: панель уезжает в drawer по бургеру, и это правильно — места нет.
 * Планшет: 900+ px пустуют, а чат прижат к одной стороне. Здесь панель живёт
 * всегда и знает два положения:
 *
 *   минимальное (76) — только точки-сессии и иконки отделов;
 *   раскрытое (~40% ширины, максимум 420) — поиск, полные названия, время.
 *
 * Ширина анимируется, поэтому переход — не рывок, а выдох. Активный чат
 * помечен полосой слева; работающий — пульсирующей точкой.
 */
import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import Reanimated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { AppIcon } from "../design-system/components/AppIcon";
import { fonts } from "../theme/tokens";
import type { Session } from "../store/AppStore";

const MINI = 76;

function timeAgo(ts: number): string {
  const d = Math.max(0, Date.now() - ts);
  const m = Math.floor(d / 60000);
  if (m < 1) return "сейчас";
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ч`;
  return `${Math.floor(h / 24)} д`;
}

export function TabletRail({
  sessions,
  activeId,
  streaming,
  onSelect,
  onNew,
  onNavigate,
  width,
  theme,
}: {
  sessions: Session[];
  activeId?: string | null;
  streaming?: Record<string, boolean>;
  onSelect: (id: string) => void;
  onNew: () => void;
  onNavigate: (route: string) => void;
  width: number;
  theme: any;
}) {
  const [open, setOpen] = useState(true);
  const [q, setQ] = useState("");
  const full = Math.min(420, Math.round(width * 0.4));
  const w = useSharedValue(open ? full : MINI);

  React.useEffect(() => {
    w.value = withTiming(open ? full : MINI, { duration: 240 });
  }, [open, full, w]);

  const box = useAnimatedStyle(() => ({ width: w.value }));

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return sessions.filter((x) => !s || x.name.toLowerCase().includes(s));
  }, [sessions, q]);

  const routes = [
    { key: "Agent", icon: "bolt", title: "Агент" },
    { key: "Providers", icon: "link", title: "Провайдеры" },
    { key: "Settings", icon: "settings", title: "Настройки" },
  ];

  return (
    <Reanimated.View
      style={[
        box,
        {
          borderRightWidth: 1,
          borderRightColor: theme.border,
          backgroundColor: theme.bg,
          paddingTop: 14,
          paddingBottom: 12,
        },
      ]}
    >
      {/* шапка панели: знак и переключатель */}
      <Pressable
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: open ? 16 : 0,
          justifyContent: open ? "flex-start" : "center",
          height: 34,
          opacity: pressed ? 0.6 : 1,
        })}
        accessibilityLabel={open ? "Свернуть панель" : "Развернуть панель"}
      >
        <View style={{ width: 26, height: 26, borderRadius: 8, backgroundColor: theme.text, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: theme.bg, fontSize: 13, fontFamily: fonts.sansDemi }}>A</Text>
        </View>
        {open ? (
          <>
            <Text style={{ color: theme.text, fontSize: 14, fontFamily: fonts.sansDemi, flex: 1 }}>Aso</Text>
            <AppIcon name="arrow-left" size={14} color={theme.mute} />
          </>
        ) : null}
      </Pressable>

      {/* новый чат */}
      <Pressable
        onPress={onNew}
        style={({ pressed }) => ({
          marginTop: 14,
          marginHorizontal: open ? 12 : 10,
          height: 38,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.border,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: open ? "flex-start" : "center",
          gap: 8,
          paddingHorizontal: open ? 12 : 0,
          opacity: pressed ? 0.6 : 1,
        })}
        accessibilityLabel="Новый чат"
      >
        <AppIcon name="plus" size={17} color={theme.text} />
        {open ? <Text style={{ color: theme.text, fontSize: 13 }}>Новый чат</Text> : null}
      </Pressable>

      {/* поиск */}
      {open ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: theme.surface2, borderRadius: 10, height: 34, paddingHorizontal: 10, marginHorizontal: 12, marginTop: 10 }}>
          <AppIcon name="search" size={14} color={theme.mute} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Поиск"
            placeholderTextColor={theme.mute}
            style={{ flex: 1, color: theme.text, fontSize: 12.5, paddingVertical: 0 }}
            autoCorrect={false}
          />
        </View>
      ) : (
        <Pressable onPress={() => setOpen(true)} style={{ alignItems: "center", marginTop: 10, paddingVertical: 6 }} accessibilityLabel="Поиск">
          <AppIcon name="search" size={17} color={theme.mute} />
        </Pressable>
      )}

      {/* сессии */}
      <ScrollView style={{ flex: 1, marginTop: 10 }} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: open ? 8 : 6, paddingBottom: 8 }}>
        {open ? (
          <Text style={{ color: theme.mute, fontSize: 9, fontFamily: fonts.mono, letterSpacing: 1, paddingHorizontal: 8, marginBottom: 6 }}>
            ЧАТЫ · {list.length}
          </Text>
        ) : null}

        {list.map((s) => {
          const on = s.id === activeId;
          const live = !!streaming?.[s.id];
          return (
            <Pressable
              key={s.id}
              onPress={() => onSelect(s.id)}
              style={({ pressed }) => ({
                flexDirection: open ? "row" : "column",
                alignItems: "center",
                gap: 9,
                paddingVertical: open ? 8 : 5,
                paddingHorizontal: open ? 9 : 0,
                borderRadius: 10,
                backgroundColor: on ? theme.surface2 : "transparent",
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <View style={{ width: 26, height: 26, borderRadius: 8, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: on ? theme.text : theme.border }}>
                {live ? (
                  <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.text }} />
                ) : (
                  <Text style={{ color: on ? theme.text : theme.dim, fontSize: 11, fontFamily: fonts.mono }}>
                    {(s.name || "·").trim().slice(0, 1).toUpperCase()}
                  </Text>
                )}
              </View>
              {open ? (
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: on ? theme.text : theme.dim, fontSize: 12.5 }}>
                    {s.name}
                  </Text>
                </View>
              ) : null}
              {open ? (
                <Text style={{ color: theme.mute, fontSize: 9.5, fontFamily: fonts.mono }}>{timeAgo(s.updatedAt)}</Text>
              ) : null}
            </Pressable>
          );
        })}

        {list.length === 0 ? (
          <Text style={{ color: theme.mute, fontSize: 11, textAlign: "center", marginTop: 16 }}>
            {q ? "Ничего не найдено" : "Чатов пока нет"}
          </Text>
        ) : null}
      </ScrollView>

      {/* низ: отделы */}
      <View style={{ borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 8, paddingHorizontal: open ? 8 : 6 }}>
        {routes.map((r) => (
          <Pressable
            key={r.key}
            onPress={() => onNavigate(r.key)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: open ? "flex-start" : "center",
              gap: 10,
              height: 36,
              borderRadius: 10,
              paddingHorizontal: open ? 9 : 0,
              opacity: pressed ? 0.6 : 1,
            })}
            accessibilityLabel={r.title}
          >
            <AppIcon name={r.icon as any} size={17} color={theme.dim} />
            {open ? <Text style={{ color: theme.dim, fontSize: 12.5 }}>{r.title}</Text> : null}
          </Pressable>
        ))}
      </View>
    </Reanimated.View>
  );
}
