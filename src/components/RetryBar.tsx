/**
 * Строка повтора над капсулой ввода.
 *
 * Механика (выбрана по макету F4): капсула НЕ меняется — она непрозрачная и
 * лежит сверху. Красное окно стоит ЗА ней, шириной ровно с капсулу; снизу оно
 * уходит внутрь капсулы и там обрезается, поэтому видно только то, что
 * высунулось сверху. В выемках верхних углов капсулы (там, где радиус уводит
 * её край внутрь) красное проглядывает по краям — это и читается как «окно
 * вылезло из-за капсулы».
 *
 * Радиус — как у капсулы (26). Внутри: сегменты попыток, «Повтор N из M ·
 * причина», таймер с десятыми и тающая полоска по низу видимой части.
 */
import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";
import type { RetryInfo } from "../core/gateway";

/** Сколько окно видно над капсулой. */
const VISIBLE = 34;
/** Радиус капсулы: ниже этой точки окно уже спрятано за ней. */
const CAP_RADIUS = 26;

export function RetryBar({
  info,
  capH,
  danger,
  fontMedium,
  fontMono,
  nOfM,
  reasonLabel,
  secUnit,
  dec,
}: {
  info: RetryInfo | null;
  /** Высота капсулы: от неё зависит, сколько окна уходит внутрь. */
  capH: number;
  danger: string;
  fontMedium: string;
  fontMono: string;
  /** «Повтор 2 из 3» — без причины. */
  nOfM: string;
  /** «лимит запроса» — по коду причины. */
  reasonLabel: string;
  /** Единица таймера: «с» или «s». */
  secUnit: string;
  /** Разделитель дробной части: «,» в русском, «.» в английском. */
  dec: string;
}) {
  const [shown, setShown] = useState<RetryInfo | null>(info);
  const anim = useRef(new Animated.Value(info ? 1 : 0)).current;
  const [now, setNow] = useState(Date.now());

  // Появление/уход: выезжает из-за капсулы вверх, уезжает обратно.
  useEffect(() => {
    if (info) {
      setShown(info);
      Animated.timing(anim, {
        toValue: 1,
        duration: 200,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    } else if (shown) {
      Animated.timing(anim, {
        toValue: 0,
        duration: 160,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setShown(null);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info]);

  // Тикаем 10 раз в секунду: цифры не прыгают, полоска тает ровно.
  useEffect(() => {
    if (!shown) return;
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [shown]);

  if (!shown) return null;

  const left = Math.max(0, shown.until - now);
  const total = Math.max(1, shown.waitMs);
  const progress = Math.max(0, Math.min(1, left / total));
  const overlap = Math.max(CAP_RADIUS, capH - CAP_RADIUS);
  const height = VISIBLE + (capH - CAP_RADIUS);

  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [VISIBLE + 6, 0] });

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        // низ окна — на широкой части капсулы: ниже неё красное не протекает
        bottom: CAP_RADIUS,
        height: Math.max(height, VISIBLE + 8),
        borderRadius: 26,
        backgroundColor: danger,
        zIndex: 0,
        opacity: anim,
        transform: [{ translateY }],
        paddingBottom: overlap,
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 14,
        gap: 9,
      }}
    >
      <View style={{ flexDirection: "row", gap: 4 }}>
        {Array.from({ length: Math.min(4, Math.max(1, shown.max)) }).map((_, i) => (
          <View
            key={i}
            style={{
              width: 15,
              height: 4,
              borderRadius: 2,
              backgroundColor: "#FFFFFF",
              opacity: i < shown.attempt - 1 ? 1 : i === shown.attempt - 1 ? 0.55 : 0.3,
            }}
          />
        ))}
      </View>
      <Text
        numberOfLines={1}
        style={{ flex: 1, fontSize: 12.5, color: "#FFFFFF", fontFamily: fontMedium }}
      >
        {nOfM + " · " + reasonLabel}
      </Text>
      <Text
        style={{
          fontSize: 12.5,
          color: "#FFFFFF",
          fontFamily: fontMono,
          fontVariant: ["tabular-nums"],
        }}
      >
        {(left / 1000).toFixed(1).replace(".", dec) + " " + secUnit}
      </Text>
      {/* тающая полоска: отступ 28, чтобы не залезать в скругления капсулы */}
      <View
        style={{
          position: "absolute",
          left: 28,
          right: 28,
          bottom: overlap + 1,
          height: 2,
          borderRadius: 1,
          backgroundColor: "rgba(255,255,255,0.30)",
        }}
      >
        <View
          style={{
            height: 2,
            borderRadius: 1,
            backgroundColor: "#FFFFFF",
            width: `${progress * 100}%`,
          }}
        />
      </View>
    </Animated.View>
  );
}
