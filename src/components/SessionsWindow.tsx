/**
 * Окно сессий — отдельное окно слева от чата. Внутри свои «Новый чат» и поиск,
 * поэтому в рельсе кнопка плюса больше не нужна, когда окно открыто.
 */
import React, { useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import Animated, { Easing as REasing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppIcon } from "../design-system/components/AppIcon";
import { useApp } from "../store/AppStore";

export function SessionsWindow({ onPicked }: { onPicked: () => void }) {
  const { theme, state, t, newSession, setActive, dispatch, deleteSession } = useApp();
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  // Поиск — белый кружок снизу, который раскрывается в поле (как выбор модели).
  const [boxW, setBoxW] = useState(0);
  const [searchOn, setSearchOn] = useState(false);
  const morph = useSharedValue(0);
  const inputRef = useRef<TextInput | null>(null);
  const fieldStyle = useAnimatedStyle(() => ({
    width: 44 + (Math.max(44, boxW - 32) - 44) * morph.value,
  }));
  const openSearch = () => {
    setSearchOn(true);
    morph.value = withTiming(1, { duration: 240, easing: REasing.bezier(0.22, 0.68, 0.2, 1) });
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  const closeSearch = () => {
    setQ("");
    morph.value = withTiming(0, { duration: 200, easing: REasing.bezier(0.4, 0, 1, 1) });
    setSearchOn(false);
    inputRef.current?.blur();
  };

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
              const live = !!(s.messages[s.messages.length - 1] as any)?.streaming;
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
                  {live && <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: theme.text }} />}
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
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>

      <Animated.View
        style={[
          {
            position: "absolute",
            left: 16,
            bottom: 14 + insets.bottom * 0,
            height: 44,
            borderRadius: 22,
            backgroundColor: theme.text,
            flexDirection: "row",
            alignItems: "center",
            overflow: "hidden",
            shadowColor: "#000",
            shadowOpacity: 0.3,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 4 },
            elevation: 6,
          },
          fieldStyle,
        ]}
      >
        <Pressable
          onPress={searchOn ? closeSearch : openSearch}
          style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
          accessibilityLabel={searchOn ? "Закрыть поиск" : "Поиск по сессиям"}
        >
          <AppIcon name={searchOn ? "close" : "search"} color={theme.bg} size={19} strokeWidth={2.1} />
        </Pressable>
        {searchOn ? (
          <TextInput
            ref={inputRef}
            value={q}
            onChangeText={setQ}
            placeholder="Название сессии"
            placeholderTextColor="rgba(8,8,10,0.45)"
            style={{ flex: 1, fontSize: 14.5, color: theme.bg, paddingRight: 14, paddingVertical: 0 }}
          />
        ) : null}
      </Animated.View>
    </View>
  );
}
