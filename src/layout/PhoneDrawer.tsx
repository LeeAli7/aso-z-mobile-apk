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
import { BackHandler, Pressable, View, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { Path as SvgPath, Svg } from "react-native-svg";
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
/** Кромка, с которой начинается свайп открытия: до 40 % ширины, но не больше
 *  176 dp. Системная зона «назад» (~20 dp) свайп всё равно забирает, поэтому
 *  полоса должна быть заметно шире неё, а палец на 411 dp обычно лежит
 *  около 96–150 dp — в 44 dp он не попадал вовсе. */
const edgeBand = (w: number) => Math.min(Math.round(w * 0.4), 176);
/** Радиус окна — тот же, что у окна чата. */
const CORNER = 26;
/** Пустые списки — стабильные ссылки, иначе React.memo панели не срабатывает. */
const EMPTY_MODELS: never[] = [];
const EMPTY_SESSIONS: never[] = [];

export function PhoneDrawer({
  chats,
  current,
  onNavigate,
  children,
}: {
  /** Открыт раздел «Чаты» — там панелью управляет ChatScreen. */
  chats: boolean;
  /** Открытый раздел: панель помечает его строку. */
  current?: string;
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
  // Свайп уже начался: строки панели на время жеста не ловят тапы. Иначе
  // палец, поехавший по названию сессии или раздела, на отпускании открывал
  // его вместо того, чтобы закрыть панель.
  const [frozen, setFrozen] = useState(false);
  const swipeAt = useRef(0);
  const markSwipe = useCallback((on: boolean) => {
    swipeAt.current = Date.now();
    setFrozen(on);
  }, []);
  // Отпускание приходит чуть позже, чем снимается frozen: тап в эти 280 мс
  // не должен считаться нажатием.
  const justSwiped = useCallback(() => Date.now() - swipeAt.current < 280, []);
  const prog = useSharedValue(0);
  // Открыто ли окно — в shared value: обычный ref в worklet-е «запекается»
  // на момент создания жеста, и отмена жеста тянула окно в закрытое состояние
  // при открытой панели.
  const openS = useSharedValue(0);
  const start = useSharedValue(0);
  const touchX = useSharedValue(0);
  const touchY = useSharedValue(0);
  /** Жест уже активирован: markSwipe зовём один раз, а не каждый кадр. */
  const actS = useSharedValue(0);

  const settle = useCallback(
    (v: boolean) => {
      openRef.current = v;
      openS.value = v ? 1 : 0;
      setOpen(v);
    },
    [openS],
  );

  const hide = useCallback(() => {
    if (!openRef.current) return;
    settle(false);
    prog.value = withTiming(0, { duration: OPEN_MS, easing: EASE });
  }, [prog, settle]);

  // Ушли в Чаты или панель ушла со своего места — догоняющую анимацию не
  // играем: окно встаёт на место в том же кадре, иначе оно 280 мс едет уже
  // без панели, а на её месте висит серая полоса.
  useEffect(() => {
    cancelAnimation(prog);
    prog.value = 0;
    if (chats) settle(false);
  }, [chats, prog, settle]);

  // Экран сменился не из панели (кнопка внутри раздела, «назад») — панель
  // закрываем: открытой она осталась бы висеть над новым экраном.
  useEffect(() => {
    if (openRef.current) hide();
    // hide меняется вместе с прогом; слушаем именно раздел
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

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
          // свайп по слайдеру или таблице тянул бы панель. Но за полосой не
          // «отменяем» жест, а просто не начинаем — иначе касание, начатое
          // правее, сгорало целиком, и свайп приходилось повторять.
          if (closed && touchX.value > band) return;
          const dirOk = closed ? dx > 0 : opened ? dx < 0 : true;
          // 12 px и угол ±40°: жест не должен требовать снайперской точности.
          if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2 && dirOk) {
            m.activate();
            if (actS.value === 0) {
              actS.value = 1;
              runOnJS(markSwipe)(true);
            }
          }
          // Отказ только когда движение явно вертикальное (прокрутка списка).
          else if (Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx)) m.fail();
        })
        .onStart((e) => {
          // translationX считается от точки касания, а жест включается позже:
          // компенсируем, иначе окно прыгало на эти пиксели в первом кадре
          start.value = prog.value - e.translationX / (drawerW || 1);
        })
        .onUpdate((e) => {
          const v = start.value + e.translationX / (drawerW || 1);
          prog.value = Math.min(1, Math.max(0, v));
        })
        .onEnd((e, success) => {
          actS.value = 0;
          // frozen снимается на том же кадре, а justSwiped() ещё 280 мс
          // отбрасывает случайный тап на отпускании.
          runOnJS(markSwipe)(false);
          if (!success) {
            prog.value = withTiming(openS.value ? 1 : 0, { duration: 220, easing: EASE });
            return;
          }
          // 300 dp/с — обычный короткий флик; 0.30 открытой панели хватает,
          // чтобы «почти получилось» не отбрасывало окно назад.
          const want =
            e.velocityX > 300 ? true : e.velocityX < -300 ? false : prog.value > 0.3;
          prog.value = withTiming(want ? 1 : 0, { duration: OPEN_MS, easing: EASE });
          runOnJS(settle)(want);
        }),
    [actS, band, chats, drawerW, markSwipe, openS, prog, settle, start, touchX, touchY],
  );

  // Окно уезжает вправо на ширину панели и на столько же теряет верх/низ —
  // ровно как в чатах. Колонка/строки при этом не пересобираются: меняется
  // только transform и внешние отступы контейнера.
  const winStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: drawerW * prog.value }],
    marginTop: 8 * prog.value,
    marginBottom: 8 * prog.value,
  }));
  // Скругление окна: в чатах углы рисуются дугами цвета панели поверх окна
  // (borderRadius на сдвинутом окне Android обрезает по несдвинутой рамке и
  // даёт серые клинья). Здесь тот же приём — иначе разделы открывались с
  // прямыми углами, хотя окно чата скруглено.
  const cornerWinStyle = useAnimatedStyle(() => ({
    opacity: prog.value <= 0.001 ? 0 : 1,
    marginTop: 8 * prog.value,
    marginBottom: 8 * prog.value,
    transform: [{ translateX: drawerW * prog.value }],
  }));

  const noop = useCallback(() => {}, []);
  const label = useCallback((k: any) => String(k), []);
  const navTo = useCallback(
    (r: string) => {
      // Палец только что тащил панель — отпускание над строкой не навигация.
      if (justSwiped()) return;
      // Раздел под панелью уже другой: закрываем панель в том же кадре, а не
      // тянем окно назад 280 мс с пустой панелью на виду.
      cancelAnimation(prog);
      prog.value = 0;
      settle(false);
      onNavigate(r);
    },
    [justSwiped, onNavigate, prog, settle],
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
          <Animated.View
            pointerEvents="none"
            style={[
              { position: "absolute", left: 0, top: 0, bottom: 0, width: CORNER, zIndex: 15 },
              cornerWinStyle,
            ]}
          >
            <Svg width={CORNER} height={CORNER} style={{ position: "absolute", top: 0, left: 0 }}>
              <SvgPath
                d={`M0 0 L0 ${CORNER} A${CORNER} ${CORNER} 0 0 1 ${CORNER} 0 Z`}
                fill={theme.surface}
              />
            </Svg>
            <Svg width={CORNER} height={CORNER} style={{ position: "absolute", bottom: 0, left: 0 }}>
              <SvgPath
                d={`M0 ${CORNER} L0 0 A${CORNER} ${CORNER} 0 0 0 ${CORNER} ${CORNER} Z`}
                fill={theme.surface}
              />
            </Svg>
          </Animated.View>
        )}

        {/* Полоска окна, оставшаяся справа от панели, — ручка панели, а не
            раздел: тап закрывает. Без неё тап по краю нажимал то, что под
            ним спрятано (стрелку «назад», карточку проекта). */}
        {chats || !open ? null : (
          <Pressable
            onPress={hide}
            style={{ position: "absolute", left: drawerW, right: 0, top: 0, bottom: 0, zIndex: 12 }}
          />
        )}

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
            current={current}
            frozen={frozen}
          />
        )}
      </View>
    </GestureDetector>
  );
}
