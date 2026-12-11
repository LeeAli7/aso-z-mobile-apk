/**
 * Aso-z 2.0 — навигация по Kimi (4 вкладки: Чат / Поиск / Агент / Мои).
 * Всё в стиле Kimi: тёмный #0D0D0D, капсулы, Geist Mono, без эмодзи.
 */
import React, { useEffect, useState } from "react";
import { Platform, PermissionsAndroid, View, useWindowDimensions } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { StatusBar } from "expo-status-bar";
import { useFonts } from "expo-font";
import { GestureHandlerRootView, GestureDetector, Gesture } from "react-native-gesture-handler";
import Animated, { useSharedValue, useAnimatedStyle, withTiming, runOnJS, Easing as REasing } from "react-native-reanimated";
import { NavigationContainer, DefaultTheme, DarkTheme, createNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { AppProvider, useApp } from "./src/store/AppStore";
import { ChatScreen } from "./src/screens/ChatScreen";
import { VibeScreen } from "./src/screens/VibeScreen";
import { VibeProjectScreen } from "./src/screens/VibeProjectScreen";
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
import { SidePanel } from "./src/components/SidePanel";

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
function RootNav() {
  const { theme } = useApp();
  const { width: W } = useWindowDimensions();
  const tablet = W >= 720;
  const railMax = Math.min(320, Math.round(W * 0.34));
  const insetsWindow = 8;

  const [collapsed, setCollapsed] = useState(true);
  const [route, setRoute] = useState("Main");

  const pw = useSharedValue(76);
  const prog = useSharedValue(0);
  const startW = useSharedValue(76);
  const curve = REasing.bezier(0.22, 0.68, 0.2, 1);

  useEffect(() => {
    if (!tablet) return;
    pw.value = withTiming(collapsed ? 76 : railMax, { duration: 300, easing: curve });
    prog.value = withTiming(collapsed ? 0 : 1, { duration: 240 });
  }, [collapsed, railMax, tablet]);

  const panelStyle = useAnimatedStyle(() => ({ width: pw.value }));
  const gripStyle = useAnimatedStyle(() => ({ opacity: 0.35 + prog.value * 0.4 }));

  // Ручка окна: тянем влево — панель раскрывается, вправо — сворачивается.
  const drag = Gesture.Pan()
    .onStart(() => {
      startW.value = pw.value;
    })
    .onUpdate((e) => {
      const next = Math.min(railMax, Math.max(76, startW.value - e.translationX));
      pw.value = next;
      prog.value = (next - 76) / Math.max(1, railMax - 76);
    })
    .onEnd((e) => {
      const open = pw.value > 76 + (railMax - 76) * 0.5 || e.velocityX < -420;
      pw.value = withTiming(open ? railMax : 76, { duration: 260, easing: curve });
      prog.value = withTiming(open ? 1 : 0, { duration: 220 });
      runOnJS(setCollapsed)(open);
    });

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

  const stack = (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="Main" component={ChatScreen} />
      <Stack.Screen name="Vibe" component={VibeScreen} />
      <Stack.Screen name="VibeProject" component={VibeProjectScreen} />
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
  );

  return (
    <NavigationContainer
      theme={navTheme}
      ref={navRef}
      onStateChange={() => setRoute(navRef.getCurrentRoute()?.name ?? "Main")}
    >
      {tablet ? (
        <View style={{ flex: 1, flexDirection: "row", backgroundColor: theme.bg }}>
          <Animated.View style={panelStyle}>
            <SidePanel
              w={pw}
              progress={prog}
              collapsed={collapsed}
              current={route}
              onToggle={() => setCollapsed((v) => !v)}
              onNavigate={(r) => { if (navRef.isReady()) navRef.navigate(r as never); }}
            />
          </Animated.View>

          {/* окно: скруглено, поверх панели, с ручкой для жеста */}
          <View
            style={{
              flex: 1,
              marginVertical: insetsWindow,
              marginRight: insetsWindow,
              borderRadius: 24,
              overflow: "hidden",
              backgroundColor: theme.bg,
              borderWidth: 1,
              borderColor: theme.border,
            }}
          >
            {stack}
            <View pointerEvents="box-none" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 18, justifyContent: "center" }}>
              <GestureDetector gesture={drag}>
                <View style={{ width: 18, height: 92, alignItems: "center", justifyContent: "center" }} accessibilityLabel="Ширина панели">
                  <Animated.View style={[gripStyle, { width: 3, height: 56, borderRadius: 2, backgroundColor: theme.dim }]} />
                </View>
              </GestureDetector>
            </View>
          </View>
        </View>
      ) : (
        stack
      )}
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