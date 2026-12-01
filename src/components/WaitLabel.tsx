/**
 * Надпись рядом с индикатором ожидания — настоящее состояние шага.
 *
 * Случайных фраз здесь больше нет: текст присылает сама модель первой строкой
 * ответа (‹шаг› …), а если промолчала — подпись берётся из вызванного
 * инструмента. Меняется только по факту смены шага.
 *
 * Анимации:
 *  - волна по символам — текст переливается, как лепестки диафрагмы;
 *  - смена шага — старый текст уходит вверх и гаснет, новый поднимается снизу
 *    (260 мс). Резкая подмена слова рядом с вращающейся диафрагмой читалась
 *    как рывок всего блока.
 */
import React, { useEffect, useRef } from "react";
import { StyleProp, TextStyle, View } from "react-native";
import Reanimated, {
  Easing,
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";

const BASE = "#EDEDEF";
const WAVE = "#FFFFFF";
const LINE = 18;

function WaveChar({ ch, idx, total, glow }: { ch: string; idx: number; total: number; glow: any }) {
  const st = useAnimatedStyle(() => {
    const phase = (glow.value + idx / Math.max(1, total)) % 1;
    const intensity = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
    return { color: interpolateColor(intensity, [0, 1], [BASE, WAVE]) };
  });
  return <Reanimated.Text style={st}>{ch}</Reanimated.Text>;
}

function Line({
  text,
  style,
  glow,
  swap,
  incoming,
  absolute,
}: {
  text: string;
  style?: StyleProp<TextStyle>;
  glow: any;
  swap: any;
  incoming: boolean;
  /** Уходящий текст лежит поверх нового, новый задаёт ширину блока. */
  absolute?: boolean;
}) {
  const chars = text.split("");
  const st = useAnimatedStyle(() => ({
    opacity: incoming ? swap.value : 1 - swap.value,
    transform: [{ translateY: interpolate(swap.value, [0, 1], incoming ? [7, 0] : [0, -7]) }],
  }));
  return (
    <Reanimated.Text
      numberOfLines={1}
      style={[
        {
          fontSize: 13,
          letterSpacing: 0.1,
          color: BASE,
          height: LINE,
          lineHeight: LINE,
          ...(absolute ? { position: "absolute" as const, left: 0, top: 0 } : null),
        },
        style,
        st,
      ]}
    >
      {chars.map((ch, idx) => (
        <WaveChar key={idx} ch={ch} idx={idx} total={chars.length} glow={glow} />
      ))}
    </Reanimated.Text>
  );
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
  const swap = useSharedValue(1);
  const shown = (text && text.trim()) || "Думаю";
  const prevRef = useRef<string>(shown);
  const prev = prevRef.current;
  const changed = prev !== shown;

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

  // Смена шага: старый уходит вверх, новый поднимается снизу.
  useEffect(() => {
    if (!active) return;
    if (!changed) {
      swap.value = 1;
      return;
    }
    swap.value = 0;
    swap.value = withTiming(1, { duration: 260, easing: Easing.out(Easing.cubic) });
    prevRef.current = shown;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, active]);

  return (
    <View style={{ height: LINE, justifyContent: "center", minWidth: 1 }}>
      {changed ? (
        <Line text={prev} glow={glow} swap={swap} incoming={false} absolute style={style} />
      ) : null}
      <Line text={shown} glow={glow} swap={swap} incoming={true} style={style} />
    </View>
  );
}
