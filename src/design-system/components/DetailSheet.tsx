/**
 * DetailSheet — окно снизу с ДВУМЯ положениями: полуоткрыто и 80%.
 *
 * Зачем: старый Sheet открывался на одну высоту и рисовал заголовок внутри
 * панели, да ещё и контент с собственной «карточкой» — получалось окно в
 * окне. Здесь одно окно: заголовок живёт В ГРАДИЕНТЕ сверху (плавно уходит
 * в прозрачность), контент скроллится ПОД ним, а не в отдельной рамке.
 *
 * Механика:
 *  - панель всегда высотой 80% экрана, ездит translateY (нативный драйвер);
 *  - полуоткрыто = сдвиг на 30% экрана, 80% = сдвиг 0;
 *  - тянем за шапку вверх/вниз → пружина к ближайшему положению;
 *  - вниз за порог → плавно закрывается (backdrop гаснет вместе с ней).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, Modal, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { useApp } from "../../store/AppStore";
import { fonts } from "../../theme/tokens";

export type DetailSheetProps = {
  visible: boolean;
  onClose: () => void;
  title: string;
  /** Вторая строка в шапке: «+18 −6 · 9,4 КБ». */
  subtitle?: string;
  /** Кнопка справа в шапке (копировать и т.п.). */
  action?: React.ReactNode;
  children: React.ReactNode;
  /** Доля экрана в полуоткрытом положении. */
  half?: number;
};

export function DetailSheet({ visible, onClose, title, subtitle, action, children, half = 0.46 }: DetailSheetProps) {
  const { theme } = useApp();
  const insets = useSafeAreaInsets();
  const { height: H } = useWindowDimensions();

  const FULL = Math.min(0.82, 0.9);
  const PANEL = H * FULL;                 // высота панели
  const Y_FULL = 0;                        // верх панели у 80%
  const Y_HALF = PANEL - H * half;         // полуоткрыто
  const Y_CLOSED = PANEL + insets.bottom + 40;

  const y = useRef(new Animated.Value(Y_CLOSED)).current;
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  /** Текущая точка покоя, от неё считаем перетаскивание. */
  const rest = useRef(Y_HALF);

  const to = useCallback(
    (v: number, speed = 20) => {
      rest.current = v;
      Animated.spring(y, {
        toValue: v,
        useNativeDriver: true,
        speed: speed + 6,
        bounciness: 0,
        overshootClamping: true,
      }).start();
    },
    [y],
  );

  const close = useCallback(() => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    Animated.timing(y, {
      toValue: Y_CLOSED,
      duration: 210,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      leavingRef.current = false;
      setLeaving(false);
      onClose();
    });
  }, [Y_CLOSED, onClose, y]);

  useEffect(() => {
    if (visible) {
      leavingRef.current = false;
      setLeaving(false);
      y.stopAnimation();
      y.setValue(Y_CLOSED);
      rest.current = Y_HALF;
      requestAnimationFrame(() => to(Y_HALF, 18));
    }
  }, [visible, Y_CLOSED, Y_HALF, to, y]);

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 4,
      onPanResponderGrant: () => y.stopAnimation(),
      onPanResponderMove: (_e, g) => {
        const v = rest.current + g.dy;
        y.setValue(Math.max(Y_FULL - 8, Math.min(Y_CLOSED, v)));
      },
      onPanResponderRelease: (_e, g) => {
        const v = rest.current + g.dy;
        // вниз много или резкий флик вниз — закрываем
        if (g.vy > 1.2 || v > Y_CLOSED - (Y_CLOSED - Y_HALF) * 0.35) {
          close();
          return;
        }
        if (rest.current === Y_FULL) {
          // из полного: вниз на 40 px или флик — обратно в полу
          to(g.dy > 40 || g.vy > 0.4 ? Y_HALF : Y_FULL);
          return;
        }
        // снизу: вверх на 40 px или флик вверх — на 82%.
        // Раньше порог был «выше середины» (≈135 px) — до него не дотягивались.
        to(g.dy < -40 || g.vy < -0.4 ? Y_FULL : Y_HALF);
      },
      onPanResponderTerminate: () => to(rest.current),
    }),
  ).current;

  const backdrop = y.interpolate({
    inputRange: [Y_FULL, Y_CLOSED],
    outputRange: [1, 0],
    extrapolate: "clamp",
  });

  return (
    <Modal visible={visible || leaving} transparent animationType="none" onRequestClose={close} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: theme.scrim, opacity: backdrop }]}>
          <Pressable style={{ flex: 1 }} onPress={close} accessibilityLabel="Закрыть" />
        </Animated.View>

        <Animated.View
          style={{
            height: PANEL,
            transform: [{ translateY: y }],
            backgroundColor: theme.surface,
            borderTopLeftRadius: 22,
            borderTopRightRadius: 22,
            overflow: "hidden",
            paddingBottom: insets.bottom + 8,
          }}
        >
          {/* шапка: компактная, заголовок лежит В градиенте.
              Высота ~62: полоска, строка, подпись — без пустоты. */}
          <View
            {...pan.panHandlers}
            style={{ position: "absolute", top: 0, left: 0, right: 0, zIndex: 5, elevation: 6 }}
          >
            <LinearGradient
              colors={[theme.surface, theme.surface, "rgba(0,0,0,0)"] as any}
              locations={[0, 0.72, 1]}
              style={{ paddingTop: 6, paddingBottom: 18, paddingHorizontal: 16 }}
            >
              <View style={{ alignItems: "center", paddingVertical: 4 }}>
                <View style={{ width: 34, height: 3, borderRadius: 2, backgroundColor: theme.mute, opacity: 0.6 }} />
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", marginTop: 2, gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: theme.text, fontSize: 14.5, fontFamily: fonts.sansDemi, letterSpacing: -0.2 }}>
                    {title}
                  </Text>
                  {subtitle ? (
                    <Text numberOfLines={1} style={{ color: theme.mute, fontSize: 10, fontFamily: fonts.mono, marginTop: 1 }}>
                      {subtitle}
                    </Text>
                  ) : null}
                </View>
                {action}
              </View>
            </LinearGradient>
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{
              paddingTop: subtitle ? 74 : 62,
              paddingHorizontal: 16,
              // низ: строки доходят до края, но последнюю можно поднять выше пальца
              paddingBottom: 64 + insets.bottom,
            }}
            showsVerticalScrollIndicator={false}
          >
            {children}
          </ScrollView>

          {/* нижнее затухание: последняя строка уходит в фон, а не обрубается */}
          <LinearGradient
            pointerEvents="none"
            colors={["rgba(0,0,0,0)", theme.surface] as any}
            style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 28 }}
          />
        </Animated.View>
      </View>
    </Modal>
  );
}
