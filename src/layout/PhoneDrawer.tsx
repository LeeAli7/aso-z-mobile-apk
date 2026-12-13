/**
 * Телефонная панель вне раздела «Чаты».
 *
 * В чатах панель живёт внутри ChatScreen: её открывает уехавшее окно, а
 * закрывает свайп или бургер. В Настройках, Проектах, Агентах и остальных
 * разделах панели не было вовсе — выйти из раздела можно было только кнопкой
 * «назад». Здесь та же логика, что в чатах и на планшете: окно уезжает вправо,
 * панель стоит на месте. Открывается свайпом от левого края экрана.
 *
 * Содержимое панели — только отделы: список сессий, «Новый чат» и поиск
 * принадлежат чатам и здесь не нужны, отделы занимают их место.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  Easing as REasing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { DrawerLineArt } from "../components/DrawerLineArt";
import { useApp } from "../store/AppStore";

const OPEN_MS = 280;
const EASE = REasing.bezier(0.22, 0.68, 0.2, 1);
/** Кромка, с которой начинается свайп открытия: четверть экрана, но не больше
 *  96 dp. Сама системная зона «назад» (~20 dp) свайп всё равно забирает —
 *  поэтому полоса должна быть заметно шире неё, иначе от «кромки» остаётся
 *  20–44 dp, куда палец не попадает. */
const edgeBand = (w: number) => Math.min(Math.round(w * 0.25), 96);
/** Пустые списки — стабильные ссылки, иначе React.memo панели не срабатывает. */
const EMPTY_MODELS: never[] = [];
const EMPTY_SESSIONS: never[] = [];

export function PhoneDrawer({
  chats,
  onNavigate,
  children,
}: {
  /** Открыт раздел «Чаты» — там панелью управляет ChatScreen. */
  chats: boolean;
  onNavigate: (route: string) => void;
  children: React.ReactNode;
}) {
  const { theme } = useApp();
  const { width } = useWindowDimensions();
  const drawerW = Math.min(320, Math.round(width - 64));
  /** Полоса свайпа — число, а не вызов функции: внутри worklet-а нельзя
   *  вызывать обычную JS-функцию. */
  const band = edgeBand(width);

  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const prog = useSharedValue(0);
  const start = useSharedValue(0);
  const touchX = useSharedValue(0);
  const touchY = useSharedValue(0);

  const settle = useCallback((v: boolean) => {
    openRef.current = v;
    setOpen(v);
  }, []);

  const hide = useCallback(() => {
    if (!openRef.current) return;
    settle(false);
    prog.value = withTiming(0, { duration: OPEN_MS, easing: EASE });
  }, [prog, settle]);

  // Ушли в Чаты — панели там нет. Догоняющую анимацию не играем: окно
  // встаёт на место в том же кадре, иначе оно 280 мс едет уже без панели.
  useEffect(() => {
    if (!chats || !openRef.current) return;
    cancelAnimation(prog);
    prog.value = 0;
    settle(false);
  }, [chats, prog, settle]);

  // Системная «назад» закрывает панель, а не приложение.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!openRef.current) return false;
      hide();
      return true;
    });
    return () => sub.remove();
  }, [hide]);

  // Жест один на всё время: новый Gesture.Pan на каждый рендер рвал drag.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!chats)
        .manualActivation(true)
        .onTouchesDown((e) => {
          const t = e.allTouches[0];
          if (!t) return;
          touchX.value = t.x;
          touchY.value = t.y;
        })
        .onTouchesMove((e, m) => {
          const t = e.allTouches[0];
          if (!t || e.allTouches.length > 1) return m.fail();
          const dx = t.x - touchX.value;
          const dy = t.y - touchY.value;
          const closed = prog.value < 0.02;
          const opened = prog.value > 0.98;
          // Закрытая панель открывается от левой полосы: иначе горизонтальный
          // свайп по слайдеру или таблице тянул бы панель.
          if (closed && touchX.value > band) return m.fail();
          const dirOk = closed ? dx > 0 : opened ? dx < 0 : true;
          if (Math.abs(dx) > 24 && Math.abs(dx) > Math.abs(dy) * 1.6 && dirOk) m.activate();
          // Отказ только когда движение явно вертикальное: раньше жест умирал
          // от любого случайного сдвига вниз, и панель «не открывалась».
          else if (Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx)) m.fail();
        })
        .onStart((e) => {
          // translationX считается от точки касания, а жест включается на 26 px
          // позже: компенсируем, иначе окно прыгало на эти пиксели в первом кадре
          start.value = prog.value - e.translationX / (drawerW || 1);
        })
        .onUpdate((e) => {
          const v = start.value + e.translationX / (drawerW || 1);
          prog.value = Math.min(1, Math.max(0, v));
        })
        .onEnd((e, success) => {
          if (!success) {
            prog.value = withTiming(openRef.current ? 1 : 0, { duration: 220, easing: EASE });
            return;
          }
          const want =
            e.velocityX > 420 ? true : e.velocityX < -420 ? false : prog.value > 0.45;
          prog.value = withTiming(want ? 1 : 0, { duration: OPEN_MS, easing: EASE });
          runOnJS(settle)(want);
        }),
    [band, chats, drawerW, prog, settle, start, touchX, touchY],
  );

  // Окно уезжает вправо на ширину панели и на столько же теряет верх/низ —
  // ровно как в чатах. Колонка/строки при этом не пересобираются: меняется
  // только transform и внешние отступы контейнера.
  const winStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: drawerW * prog.value }],
    marginTop: 8 * prog.value,
    marginBottom: 8 * prog.value,
  }));

  const noop = useCallback(() => {}, []);
  const label = useCallback((k: any) => String(k), []);
  const navTo = useCallback(
    (r: string) => {
      hide();
      onNavigate(r);
    },
    [hide, onNavigate],
  );

  return (
    // Жест — на неподвижном корне, а НЕ на уезжающем окне: открытое окно
    // сдвинуто вправо на всю ширину панели и обрезано overflow, поэтому
    // касания по самой панели до него не доходили — закрыть свайпом было
    // нечем, оставался только системный «назад».
    <GestureDetector gesture={pan}>
      <View style={{ flex: 1, backgroundColor: theme.surface }}>
        <Animated.View
          style={[
            // Панель — задний план, окно едет ПОВЕРХ неё. Без zIndex окно
            // рисовалось под панелью, и левая полоса была закрыта всегда.
            { flex: 1, backgroundColor: theme.bg, overflow: "hidden", zIndex: 10 },
            winStyle,
          ]}
        >
          {children}
        </Animated.View>

        {chats ? null : (
          <DrawerLineArt
            width={drawerW}
            visible={open}
            theme={theme}
            t={label}
            models={EMPTY_MODELS}
            modelName=""
            onSelectModel={noop}
            onNewChat={noop}
            onNavigate={navTo}
            sessions={EMPTY_SESSIONS}
            onSelectSession={noop}
            chats={false}
          />
        )}
      </View>
    </GestureDetector>
  );
}
