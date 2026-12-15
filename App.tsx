/**
 * Aso-z 2.0 — навигация по Kimi (4 вкладки: Чат / Поиск / Агент / Мои).
 * Всё в стиле Kimi: тёмный #0D0D0D, капсулы, Geist Mono, без эмодзи.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Platform, PermissionsAndroid, Pressable, Text, View, useWindowDimensions } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { StatusBar } from "expo-status-bar";
import { useFonts } from "expo-font";
import { GestureHandlerRootView, GestureDetector, Gesture } from "react-native-gesture-handler";
import Animated, {
  Easing as REasing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { NavigationContainer, DefaultTheme, DarkTheme, StackActions, createNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { AppIcon } from "./src/design-system/components/AppIcon";

import { AppProvider, useApp } from "./src/store/AppStore";
import { ChatScreen } from "./src/screens/ChatScreen";
import { SettingsScreen } from "./src/screens/SettingsScreen";
import { ProvidersScreen } from "./src/screens/ProvidersScreen";
import { AgentScreen } from "./src/screens/AgentScreen";
import { AgentSettingsScreen } from "./src/screens/AgentSettingsScreen";
import { ConnectorsScreen } from "./src/screens/ConnectorsScreen";
import { KanbanScreen } from "./src/screens/KanbanScreen";
import { UsageScreen } from "./src/screens/UsageScreen";
import { OnboardingScreen } from "./src/screens/OnboardingScreen";
import { TerminalScreen } from "./src/screens/TerminalScreen";
import { StorageScreen } from "./src/screens/StorageScreen";
import { ToastHost, showToast } from "./src/design-system/components/Toast";
import { ErrorBannerHost } from "./src/components/ErrorBanner";
import { BootSplash } from "./src/components/loaders/BootSplash";
import { LoaderLab } from "./src/screens/LoaderLab";
import { Rail } from "./src/components/Rail";
import { SessionsWindow } from "./src/components/SessionsWindow";
import { computeWindows } from "./src/layout/windows";
import { WinProvider } from "./src/layout/winCtx";
import { PhoneDrawer } from "./src/layout/PhoneDrawer";
import { isRootRoute, rootOf } from "./src/nav/routes";

/**
 * Проверка доступа к хранилищу при каждом запуске приложения (п.3).
 * Если разрешения нет — показываем системный экран Android:
 *  • Android < 11 — системный диалог «Разрешить доступ к файлам» (PermissionsAndroid).
 *  • Android 11+  — системный экран «Все файлы» (нативно, через AsoRuntime).
 * Android сам не показывает диалог повторно, если пользователь уже отказал —
 * в этом случае юзер включит «Все файлы» вручную в настройках.
 */
let storageCheckRan = false;
async function ensureStoragePermission(): Promise<void> {
  if (Platform.OS !== "android" || storageCheckRan) return;
  storageCheckRan = true;
  try {
    const { hasStorageAccess, openStorageSettings } = await import("./modules/aso-runtime/src");
    const has = await hasStorageAccess().catch(() => false);
    if (has) return;
    if ((Platform.Version as number) < 30) {
      // системный диалог Android
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE,
      );
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        showToast("err", "Без доступа к файлам агент не сможет читать хранилище");
      }
    } else {
      // системный экран «Все файлы» (Android 11+)
      await openStorageSettings().catch(() => false);
    }
  } catch {
    // безопасно молчим — разрешения не критичны для обычного чата
  }
}

const Stack = createNativeStackNavigator();

const navRef = createNavigationContainerRef<any>();

/**
 * Планшет: панель — задний план, экран приложения — окно поверх него.
 * Чатов, настроек и остальных экранов касается только окно; панель
 * не уезжает и не пересоздаётся, поэтому «вкладка Чаты» — это просто Main.
 */
/**
 * Оболочка планшета и телефона.
 *
 *  • Rail 76 — всегда в свёрнутом виде, открывать нечем.
 *  • Окно сессий — отдельное окно, лежит левее окна чата.
 *  • Окно чата — постоянной ширины. Открытие сессий его только сдвигает,
 *    поэтому текст, пузыри и кнопка модели не пересобираются.
 *  • Живой край — только вертикальная полоска на левой кромке окна чата.
 */
function RootNav() {
  const { theme, newChatIfIdle, setActive } = useApp();
  const { width: W } = useWindowDimensions();
  const L = computeWindows(W);
  const shift = L.sessionsW + L.gap;

  const [route, setRoute] = useState("Main");
  // на планшете сессии открыты сразу: чат и список — два окна рядом
  const [open, setOpen] = useState(L.tablet);
  // выбор пользователя живёт дольше экрана: ушёл в настройки и вернулся —
  // окно сессий в том же состоянии, в котором его оставили
  const prefOpen = useRef(L.tablet);
  const setOpenPref = (v: boolean) => {
    prefOpen.current = v;
    setOpen(v);
  };
  const p = useSharedValue(L.tablet ? 1 : 0);
  const startP = useSharedValue(0);

  useEffect(() => {
    p.value = withTiming(open ? 1 : 0, { duration: 320, easing: REasing.bezier(0.22, 0.68, 0.2, 1) });
  }, [open]);

  // Окно сессий — принадлежность именно чатов. Ушли в настройки — оно
  // закрывается, и открыть его там нечем: ручки на других экранах нет.
  const chatsRoute = rootOf(route) === "Main";
  // Позицию ставим ДО отрисовки раздела (layout-эффект, не обычный): белая
  // кнопка монтируется сразу в шапке окна сессий. С обычным эффектом первый
  // кадр рисовался в закрытой позиции — кружком в рельсе, — и кнопка
  // «дёргалась» вправо на глазах.
  useLayoutEffect(() => {
    if (!L.tablet) return;
    // вне чатов окно прячем, но выбор пользователя не теряем
    const want = chatsRoute ? prefOpen.current : false;
    // ставим позицию сразу: при возврате в чаты окно уже на месте,
    // а не доезжает на глазах — двигаются только иконки рельсы
    p.value = want ? 1 : 0;
    setOpen(want);
  }, [chatsRoute, L.tablet]);

  // То же самое, но ещё раньше — в момент смены экрана: к моменту отрисовки
  // нового раздела общая переменная уже в нужном положении. Порядок важен:
  // сначала позиция, потом route.
  const syncRoute = useCallback(() => {
    const next = navRef.getCurrentRoute()?.name ?? "Main";
    if (L.tablet) {
      const want = next === "Main" ? prefOpen.current : false;
      p.value = want ? 1 : 0;
      setOpen(want);
    }
    setRoute(next);
  }, [L.tablet]);

  // Жест создаётся один раз: при каждом ре-рендере (а он бывает на каждой
  // смене экрана) новый Gesture.Pan рвал бы уже начатый drag.
  const drag = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-4, 4])
        .hitSlop({ left: 16, right: 16 })
        .onStart(() => {
          startP.value = p.value;
        })
        .onUpdate((e) => {
          const v = startP.value + e.translationX / shift;
          p.value = v < 0 ? 0 : v > 1 ? 1 : v;
        })
        .onEnd((e) => {
          const want = e.velocityX > 320 ? true : e.velocityX < -320 ? false : p.value >= 0.5;
          p.value = withTiming(want ? 1 : 0, { duration: 260, easing: REasing.bezier(0.22, 0.68, 0.2, 1) });
          runOnJS(setOpenPref)(want);
        }),
    [shift],
  );

  // Планшет: окно стоит на месте (travel 0), телефон: уезжает за сессиями.
  // Ручка — на левой кромке ОКНА ЧАТА (а не стыка): она едет вместе с рамкой.
  const insets = useSafeAreaInsets();
  // Белая кнопка «Новая сессия»: в рельсе стоит кружком, при открытии окна
  // сессий уезжает вправо и растягивается в его шапку — вместо надписи.
  const heroTopClosed = insets.top + 14;
  const heroTopOpen = L.pad + (insets.top > 0 ? Math.max(6, insets.top - 8) : 10) + 5;
  const heroLeftClosed = 16;
  const heroLeftOpen = L.railW + L.pad + 14;
  const heroWOpen = Math.max(44, L.sessionsW - 28);
  const heroStyle = useAnimatedStyle(() => ({
    top: heroTopClosed + (heroTopOpen - heroTopClosed) * p.value,
    left: heroLeftClosed + (heroLeftOpen - heroLeftClosed) * p.value,
    width: 44 + (heroWOpen - 44) * p.value,
  }));
  const heroLabelStyle = useAnimatedStyle(() => {
    const t = Math.min(1, Math.max(0, (p.value - 0.45) / 0.35));
    return { opacity: t, width: 104 * t, marginLeft: 8 * t, transform: [{ translateY: 4 * (1 - t) }] };
  });

  const gripStyle = useAnimatedStyle(() => ({
    left: L.baseLeft + (L.sessionsW + L.gap) * p.value - 9,
  }));
  // Окно сессий стоит на месте и схлопывается своим правым краем; окно чата
  // едет вправо на ту же величину и потому НИКОГДА не пересекается с ним —
  // зазор между окнами сохраняется на всём протяжении анимации. Текст внутри
  // чата не пересобирается: колонка постоянной ширины сдвигается только
  // transform'ом (см. ChatScreen colStyle).
  const sessionBoxStyle = useAnimatedStyle(() => ({
    width: L.sessionsW * p.value,
    opacity: p.value <= 0.001 ? 0 : 1,
  }));
  const chatBoxStyle = useAnimatedStyle(() => ({
    left: L.baseLeft + (L.sessionsW + L.gap) * p.value,
  }));

  const navTheme = {
    ...(theme.name === "dark" ? DarkTheme : DefaultTheme),
    colors: {
      ...(theme.name === "dark" ? DarkTheme.colors : DefaultTheme.colors),
      background: theme.bg,
      card: theme.surface,
      text: theme.text,
      border: theme.border,
      primary: theme.accent,
    },
  };

  const stack = useMemo(() => (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="Main" component={ChatScreen} />
      <Stack.Screen name="Settings" component={SettingsScreen} />
      <Stack.Screen name="Agents" component={AgentScreen} />
      <Stack.Screen name="AgentSettings" component={AgentSettingsScreen} />
      <Stack.Screen name="Providers" component={ProvidersScreen} />
      <Stack.Screen name="Connectors" component={ConnectorsScreen} />
      <Stack.Screen name="Kanban" component={KanbanScreen} />
      <Stack.Screen name="Usage" component={UsageScreen} />
      <Stack.Screen name="Terminal" component={TerminalScreen} />
      <Stack.Screen name="Storage" component={StorageScreen} />
    </Stack.Navigator>
  ), []);

  /**
   * Переход из панели. Глубина — два уровня: корень раздела и экран внутри
   * него. Переход в другой корень сначала схлопывает стек до «Чаты», иначе
   * «Настройки» поверх «Доски» давали третий уровень и «назад» возвращал не
   * в раздел, а в чужой экран.
   */
  const go = (r: string) => {
    if (!navRef.isReady()) return;
    const current = navRef.getCurrentRoute()?.name;
    if (current === r) return;
    if (isRootRoute(r) && r !== "Main" && navRef.canGoBack()) {
      navRef.dispatch(StackActions.popToTop());
    }
    navRef.navigate(r as never);
  };

  const newChat = () => {
    const id = newChatIfIdle();
    setActive(id);
    go("Main");
  };

  // Телефон — всё как было: одно окно чата на весь экран и шторка внутри него.
  // Окна, рельса и живой край — только планшет.
  if (!L.tablet) {
    return (
      <PhoneDrawer chats={chatsRoute} current={rootOf(route)} onNavigate={go}>
        <NavigationContainer
          theme={navTheme}
          ref={navRef}
          onStateChange={syncRoute}
        >
          {stack}
        </NavigationContainer>
      </PhoneDrawer>
    );
  }

  return (
    <NavigationContainer
      theme={navTheme}
      ref={navRef}
      onStateChange={syncRoute}
    >
      {/* Задник планшета — серая поверхность, как под окном чата на телефоне:
          окна-карточки читаются на ней, а не сливаются с чёрным фоном. */}
      <View style={{ flex: 1, flexDirection: "row", backgroundColor: theme.surface }}>
        <Rail width={L.railW} current={rootOf(route)} onNavigate={go} onNewChat={newChat} lifted={open || !chatsRoute} />

        {chatsRoute ? (
          // Статичная поза = поза при закрытом окне сессий только если окно
          // действительно закрыто. Иначе первый кадр после смены вкладки
          // рисовался «закрытым» — белый кружок в рельсе мелькал, — и только
          // следующим кадром кнопка прыгала в шапку окна.
          <Animated.View
            style={[
              {
                position: "absolute",
                height: 44,
                zIndex: 50,
                elevation: 12,
                top: prefOpen.current ? heroTopOpen : heroTopClosed,
                left: prefOpen.current ? heroLeftOpen : heroLeftClosed,
                width: prefOpen.current ? heroWOpen : 44,
              },
              heroStyle,
            ]}
          >
            <Pressable
              onPress={newChat}
              accessibilityLabel="Новая сессия"
              style={({ pressed }) => ({
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: theme.text,
                borderRadius: 22,
                overflow: "hidden",
                opacity: pressed ? 0.88 : 1,
              })}
            >
              <AppIcon name="plus" color={theme.bg} size={19} strokeWidth={2.2} />
              <Animated.Text numberOfLines={1} style={[{ color: theme.bg, fontSize: 14.5, fontWeight: "600", overflow: "hidden", opacity: prefOpen.current ? 1 : 0, width: prefOpen.current ? 104 : 0 }, heroLabelStyle]}>
                Новая сессия
              </Animated.Text>
            </Pressable>
          </Animated.View>
        ) : null}

        <View style={{ flex: 1, overflow: "hidden" }}>
          <Animated.View
            style={[
              {
                position: "absolute",
                top: L.pad, bottom: L.pad,
                left: L.baseLeft,
                width: L.sessionsW,
                borderRadius: 22,
                zIndex: 3,
                elevation: 8,
                // сужается при закрытии — содержимое фиксированной ширины
                // обрезается справа, а не сжимается
                overflow: "hidden",
                shadowColor: "#000", shadowOpacity: 0.4, shadowRadius: 20,
                shadowOffset: { width: 6, height: 0 },
              },
              sessionBoxStyle,
            ]}
          >
            <View style={{ flex: 1, width: L.sessionsW }}>
              <View
                style={{
                  flex: 1,
                  borderRadius: 22,
                  backgroundColor: theme.bg,
                  borderWidth: 1,
                  borderColor: theme.border,
                  overflow: "hidden",
                }}
              >
                <SessionsWindow onPicked={() => { if (!L.tablet) setOpen(false); go("Main"); }} />
              </View>
            </View>
          </Animated.View>

          <Animated.View
            style={[
              {
                position: "absolute",
                top: L.pad,
                bottom: L.pad,
                right: L.pad,
                borderRadius: 22,
                backgroundColor: theme.bg,
                borderWidth: 1,
                borderColor: theme.border,
                overflow: "hidden",
                zIndex: 2,
              },
              chatBoxStyle,
            ]}
          >
            <WinProvider value={p}>{stack}</WinProvider>
          </Animated.View>

        {/* Живой край — левая кромка окна чата. В настройках его нет:
            сессии — часть чатов, не глобальная панель. */}
        {chatsRoute ? (
        <GestureDetector gesture={drag}>
          <Animated.View
            style={[
              {
                position: "absolute",
                top: "50%",
                marginTop: -28,
                width: 18,
                height: 56,
                alignItems: "center",
                justifyContent: "center",
                zIndex: 6,
                elevation: 12,
              },
              gripStyle,
            ]}
          >
            <View style={{ width: 3, height: 56, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.22)" }} />
          </Animated.View>
        </GestureDetector>
        ) : null}
        </View>
      </View>
    </NavigationContainer>
  );
}

function ThemedApp() {
  const { theme } = useApp();
  // При каждом запуске приложения — проверка доступа к хранилищу (п.3):
  // системный запрос Android, если разрешение ещё не выдано.
  useEffect(() => {
    void ensureStoragePermission();
  }, []);
  return (
    <>
      <StatusBar style={theme.name === "dark" ? "light" : "dark"} />
      <RootNav />
      <ToastHost />
      <ErrorBannerHost />
    </>
  );
}

/**
 * Гейт онбординга: при первом запуске показываем 5 слайдов (приветствие +
 * разрешения: файлы/батарея/уведомления), после «Начать работу» — основное
 * приложение. Флаг aso_onboarding_done живёт в AsyncStorage.
 */
function OnboardingGate() {
  const [state, setState] = useState<"loading" | "onboarding" | "done">("loading");
  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem("aso_onboarding_done")
      .then((v) => {
        if (alive) setState(v === "1" ? "done" : "onboarding");
      })
      .catch(() => {
        if (alive) setState("done"); // не смогли прочитать — не блокируем вход
      });
    return () => {
      alive = false;
    };
  }, []);
  if (state === "loading") return null;
  if (state === "onboarding") {
    return (
      <>
        <OnboardingScreen onDone={() => setState("done")} />
      </>
    );
  }
  return <ThemedApp />;
}

const LAB_SEARCH =
  typeof window !== "undefined" && typeof window.location !== "undefined"
    ? window.location.search
    : "";
const LAB = LAB_SEARCH.indexOf("lab=") >= 0;

export default function App() {
  if (LAB) return <LoaderLab which={LAB_SEARCH.indexOf("burst") >= 0 ? "burst" : "swap"} />;
  // Шрифты Kimi (MiSans/Geist Mono/Pixelify) — вытащены из APK Kimi.
  const [fontsLoaded] = useFonts({
    "MiSansLatin-Regular": require("./assets/fonts/MiSansLatin-Regular.otf"),
    "MiSansLatin-Medium": require("./assets/fonts/MiSansLatin-Medium.otf"),
    "MiSansLatin-Demibold": require("./assets/fonts/MiSansLatin-Demibold.otf"),
    GeistMono: require("./assets/fonts/GeistMono-Regular.ttf"),
    "GeistMono-Italic": require("./assets/fonts/GeistMono-Italic.ttf"),
    PixelifySans: require("./assets/fonts/PixelifySans-Regular.ttf"),
  });
  // Шторка загрузки: чёрный экран с «взрывом капсулы». Интерфейс монтируется
  // сразу под ней и проявляется ровно в момент вспышки.
  const [booted, setBooted] = useState(false);
  if (!fontsLoaded) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppProvider>
          <OnboardingGate />
          {!booted ? <BootSplash onDone={() => setBooted(true)} /> : null}
        </AppProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}