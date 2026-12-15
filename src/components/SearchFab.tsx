/**
 * SearchFab — белый кружок с лупой, который раскрывается в поле поиска.
 *
 * Один и тот же в окне сессий на планшете и в шторке на телефоне: тап —
 * кружок плавно тянется влево в пилюлю, внутри появляется поле и курсор.
 * Крестик возвращает кружок.
 *
 * Кнопка стоит справа: тянуться к левому нижнему углу на телефоне неудобно,
 * большой палец правой руки туда не достаёт. Пилюля растёт влево, кружок
 * остаётся на своём месте у правого края.
 */
import React, { useRef, useState } from "react";
import { Keyboard, Pressable, TextInput } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { AppIcon } from "../design-system/components/AppIcon";
import { useApp } from "../store/AppStore";

export function SearchFab({
  boxW,
  value,
  onChange,
  bottom = 14,
  placeholder = "Поиск",
  inline = false,
}: {
  /** ширина контейнера: по ней считается раскрытая пилюля */
  boxW: number;
  value: string;
  onChange: (v: string) => void;
  bottom?: number;
  placeholder?: string;
  /** в потоке (футер панели), а не поверх списка */
  inline?: boolean;
}) {
  const { theme } = useApp();
  const [on, setOn] = useState(false);
  const prog = useSharedValue(0);
  const inputRef = useRef<TextInput | null>(null);
  const openW = Math.max(44, boxW - 32);

  const box = useAnimatedStyle(() => ({
    width: 44 + (openW - 44) * prog.value,
  }));

  const open = () => {
    if (on) return;
    setOn(true);
    console.log("[fab] открыть поиск");
    prog.value = withTiming(1, { duration: 240, easing: Easing.bezier(0.22, 0.68, 0.2, 1) });
    // Поле монтируется только после рендера: rAF иногда срабатывает раньше,
    // поэтому фокус ставим кадром позже — иначе клавиатура не поднимается.
    requestAnimationFrame(() => requestAnimationFrame(() => inputRef.current?.focus()));
  };

  const close = () => {
    onChange("");
    prog.value = withTiming(0, { duration: 200, easing: Easing.bezier(0.4, 0, 1, 1) });
    setOn(false);
    inputRef.current?.blur();
    // Поле скрылось — клавиатуру гасим сами: иначе она остаётся висеть
    // поверх панели, а она уже не считает её высоту.
    Keyboard.dismiss();
  };

  return (
    <Animated.View
      style={[
        inline
          ? {
              alignSelf: "flex-end",
              height: 44,
              borderRadius: 22,
              backgroundColor: theme.text,
              flexDirection: "row",
              alignItems: "center",
              overflow: "hidden",
            }
          : {
              position: "absolute",
              right: 16,
              bottom,
              height: 44,
              borderRadius: 22,
              backgroundColor: theme.text,
              flexDirection: "row",
              alignItems: "center",
              overflow: "hidden",
              elevation: 6,
              shadowColor: "#000",
              shadowOpacity: 0.3,
              shadowRadius: 12,
              shadowOffset: { width: 0, height: 4 },
            },
        box,
      ]}
    >
      {/* Поле — первым, кружок — последним: пилюля якорится по правому краю,
          поэтому раскрывается влево, а крестик остаётся под пальцем. */}
      {on ? (
        <TextInput
          ref={inputRef}
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor="rgba(8,8,10,0.45)"
          style={{ flex: 1, fontSize: 14.5, color: theme.bg, paddingLeft: 16, paddingVertical: 0 }}
        />
      ) : null}
      <Pressable
        onPress={on ? close : open}
        style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
        accessibilityLabel={on ? "Закрыть поиск" : "Поиск"}
      >
        <AppIcon name={on ? "close" : "search"} color={theme.bg} size={19} strokeWidth={2.1} />
      </Pressable>
    </Animated.View>
  );
}
