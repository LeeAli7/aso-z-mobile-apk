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
 *
 * Анимации:
 *  - появление — пружина из-за капсулы (60 fps, нативный драйвер), поэтому
 *    окно «выщёлкивается», а не выезжает линейно;
 *  - уход — короткое сжатие вниз, 160 мс;
 *  - полоска тает по времени ожидания сама (Animated, без перерисовок JS);
 *  - новая попытка — сегмент коротко толкается, чтобы смена номера была
 *    заметна боковым зрением, без чтения цифр.
 */
import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, Text, View } from "react-native";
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
  const prog = useRef(new Animated.Value(1)).current;
  const seg = useRef(new Animated.Value(1)).current;
  const [now, setNow] = useState(Date.now());

  // Появление/уход. Пружина даёт правильное «выщёлкивание» из-под капсулы;
  // линейный тайминг на этом размере читался как рывок.
  useEffect(() => {
    if (info) {
      setShown(info);
      anim.stopAnimation();
      Animated.spring(anim, {
        toValue: 1,
        damping: 17,
        stiffness: 260,
        mass: 0.65,
        useNativeDriver: true,
      }).start();
    } else if (shown) {
      anim.stopAnimation();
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

  // Новая попытка: сегмент толкается один раз.
  useEffect(() => {
    if (!info) return;
    seg.setValue(1.22);
    Animated.spring(seg, { toValue: 1, damping: 14, stiffness: 320, mass: 0.5, useNativeDriver: true }).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.attempt]);

  // Полоска: запускается один раз на ожидание и тает сама во времени.
  useEffect(() => {
    if (!info) return;
    const left = Math.max(0, info.until - Date.now());
    prog.stopAnimation();
    prog.setValue(1);
    Animated.timing(prog, {
      toValue: 0,
      duration: Math.max(120, left),
      easing: Easing.linear,
      useNativeDriver: false, // ширина — не трансформ, нативный драйвер не умеет
    }).start();
  }, [info?.until, info?.waitMs]);

  // Тикаем 10 раз в секунду: цифры не дёргаются, полоска идёт отдельно.
  useEffect(() => {
    if (!shown) return;
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [shown]);

  if (!shown) return null;

  const left = Math.max(0, shown.until - now);
  const overlap = Math.max(CAP_RADIUS, capH - CAP_RADIUS);
  const height = VISIBLE + (capH - CAP_RADIUS);

  // Выезд из-за капсулы: снизу вверх, с крошечным перелётом от пружины.
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [VISIBLE + 10, 0] });
  const scaleY = anim.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] });
  const width = prog.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] });
  const total = Math.min(4, Math.max(1, shown.max));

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
        transform: [{ translateY }, { scaleY }],
        paddingBottom: overlap,
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 14,
        gap: 9,
      }}
    >
      <View style={{ flexDirection: "row", gap: 4 }}>
        {Array.from({ length: total }).map((_, i) => {
          const current = i === shown.attempt - 1;
          // Сегмент текущей попытки дышит. У остальных ключа transform НЕТ
          // вообще: `transform: undefined` RN превращает в null, и при
          // обновлении стиля processTransform(null) падал с
          // «Cannot read property 'forEach' of null».
          const base = { width: 15, height: 4, borderRadius: 2, backgroundColor: "#FFFFFF" };
          if (current) {
            return (
              <Animated.View
                key={i}
                style={{ ...base, opacity: 0.55, transform: [{ scaleX: seg }, { scaleY: seg }] }}
              />
            );
          }
          return <View key={i} style={{ ...base, opacity: i < shown.attempt - 1 ? 1 : 0.3 }} />;
        })}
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
        <Animated.View
          style={{
            height: 2,
            borderRadius: 1,
            backgroundColor: "#FFFFFF",
            width,
          }}
        />
      </View>
    </Animated.View>
  );
}
