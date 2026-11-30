/**
 * Надпись рядом с индикатором ожидания.
 *
 * Раньше здесь крутились случайные фразы («Сверяю цифры», «Собираю пазл»):
 * они ничего не говорили о работе и просто шумели. Теперь это НАСТОЯЩЕЕ
 * состояние шага — его присылает сама модель первой строкой ответа
 * (‹шаг› …), а если модель промолчала — подпись берётся из вызванного
 * инструмента. Случайных слов больше нет.
 *
 * Волна по символам осталась: текст переливается, как лепестки диафрагмы,
 * но меняется только по факту смены шага.
 */
import React, { useEffect } from "react";
import { StyleProp, TextStyle } from "react-native";
import Reanimated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  Easing,
} from "react-native-reanimated";

const BASE = "#EDEDEF";
const WAVE = "#FFFFFF";

function WaveChar({ ch, idx, total, glow, fade }: { ch: string; idx: number; total: number; glow: any; fade: any }) {
  const st = useAnimatedStyle(() => {
    const phase = (glow.value + idx / Math.max(1, total)) % 1;
    const intensity = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
    return {
      opacity: fade.value,
      color: interpolateColor(intensity, [0, 1], [BASE, WAVE]),
    };
  });
  return <Reanimated.Text style={st}>{ch}</Reanimated.Text>;
}

export function WaitLabel({
  style,
  active = true,
  text,
}: {
  style?: StyleProp<TextStyle>;
  active?: boolean;
  /** Текущий шаг работы. Пусто — покажем «Думаю». */
  text?: string;
}) {
  const glow = useSharedValue(0);
  const fade = useSharedValue(1);
  const shown = (text && text.trim()) || "Думаю";

  useEffect(() => {
    if (!active) {
      glow.value = 0;
      return;
    }
    glow.value = withRepeat(
      withTiming(1, { duration: 2600, easing: Easing.inOut(Easing.quad) }),
      -1,
      true,
    );
    return () => {
      glow.value = 0;
    };
  }, [active, glow]);

  // Смена шага: мягкая просадка и возврат — без мигания «пустоты».
  useEffect(() => {
    if (!active) return;
    fade.value = 0.45;
    fade.value = withTiming(1, { duration: 220, easing: Easing.out(Easing.quad) });
  }, [shown, active, fade]);

  const chars = shown.split("");

  return (
    <Reanimated.Text
      numberOfLines={1}
      accessibilityLabel="Агент работает"
      style={[{ fontSize: 13, letterSpacing: 0.1, color: BASE }, style]}
    >
      {chars.map((ch, idx) => (
        <WaveChar key={idx} ch={ch} idx={idx} total={chars.length} glow={glow} fade={fade} />
      ))}
    </Reanimated.Text>
  );
}
