/**
 * Панель приложения (бургер) в стиле КРОВЬ.
 *
 * Сверху — единственное главное действие: белая капсула «Новый чат».
 * Ниже — пять разделов: Чаты, Агенты, Коннекторы, Терминал, Хранилище.
 * Шестерня настроек стоит отдельно, у нижней кромки панели и не уезжает
 * вместе со списком. Дальше поиск и список сессий.
 *
 * Никакого стекла, свечений и полупрозрачных слоёв: чёрный фон,
 * белые иконки, серый вторичный текст.
 */
import React, { useEffect, useState, useSyncExternalStore } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Reanimated, {
  Easing as REasing,
  SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { ApertureSpin } from "../design-system/components/ApertureMark";
import { SearchFab } from "./SearchFab";
import { Shimmer } from "./Shimmer";
import { AppIcon, AppIconName } from "../design-system/components/AppIcon";
import { ModelInfo } from "../core/gateway";
import { Session } from "../store/AppStore";
import { getPendingApprovals, subscribeApprovals } from "../core/approvals";
import { fonts } from "../theme/tokens";

/** Строка списка: появляется со сдвигом вверх, каскадом по индексу. */
function RowIn({ index, children }: { index: number; children: React.ReactNode }) {
  const p = useSharedValue(0);
  useEffect(() => {
    // Каскад только для первых рядов: при 50 сессиях последняя ждала больше
    // секунды, и панель открывалась «вяло». Дальше — без задержки.
    p.value = withDelay(Math.min(index, 8) * 16, withTiming(1, { duration: 170, easing: REasing.out(REasing.cubic) }));
  }, [index, p]);
  const st = useAnimatedStyle(() => ({
    opacity: p.value,
    transform: [{ translateY: (1 - p.value) * 8 }],
  }));
  return <Reanimated.View style={st}>{children}</Reanimated.View>;
}

const ROW_H = 52;

/** Пять разделов панели — без «Проектов» и без настроек: они больше не отделы. */
const DEPTS: { key: string; title: string; icon: AppIconName; route: string }[] = [
  { key: "agents", title: "Агенты", icon: "account", route: "Agents" },
  { key: "connectors", title: "Коннекторы", icon: "link", route: "Connectors" },
  { key: "terminal", title: "Терминал", icon: "terminal", route: "Terminal" },
  { key: "storage", title: "Хранилище", icon: "box", route: "Storage" },
];

/** Высота нижней полосы с шестернёй: поиск и список не заезжают под неё. */
const FOOTER_H = 54;

/**
 * Опорные точки затемнения — как в шапке чата: 64 стопа по smoothstep.
 * Двухточечный градиент на OLED даёт видимые полосы, именно из-за него
 * кромки панели выглядели «полосчато».
 */
function fadeStops(bg: string, reverse = false): any {
  const m = /^#([0-9a-f]{6})$/i.exec(String(bg || "").trim());
  const r = m ? parseInt(m[1].slice(0, 2), 16) : 0;
  const g = m ? parseInt(m[1].slice(2, 4), 16) : 0;
  const b = m ? parseInt(m[1].slice(4, 6), 16) : 0;
  const out: string[] = [];
  for (let i = 0; i < 64; i++) {
    const u = i / 63;
    const a = 1 - u * u * (3 - 2 * u);
    out.push(`rgba(${r},${g},${b},${Number(a.toFixed(4))})`);
  }
  return reverse ? out.reverse() : out;
}
const fadeStopsDown = (bg: string) => fadeStops(bg, true);

export const DrawerLineArt = React.memo(function DrawerLineArt({
  width = 320,
  visible,
  theme,
  t,
  models,
  currentModelName,
  modelName,
  onSelectModel,
  onNewChat,
  onNavigate,
  sessions,
  streaming,
  activeId,
  onSelectSession,
  cronSessions = [],
  onSessionMenu,
  chats = true,
  current,
  frozen = false,
}: {
  /** ширина телефонной панели */
  width?: number;
  visible: boolean;
  theme: any;
  t: (k: any) => string;
  models: ModelInfo[];
  currentModelName?: string | null;
  modelName: string;
  onSelectModel: (m: ModelInfo) => void;
  onNewChat: () => void;
  onNavigate: (route: string) => void;
  sessions: Session[];
  /** какие сессии сейчас работают: id → true */
  streaming?: Record<string, boolean>;
  activeId?: string | null;
  onSelectSession: (id: string) => void;
  /** Сессии автозадач — отдельный раздел, не мешаются с ручными чатами. */
  cronSessions?: Session[];
  /** Долгое нажатие по сессии — мини-окно действий. */
  onSessionMenu?: (s: Session, point?: { x: number; y: number }) => void;
  /**
   * Раздел «Чаты» открыт. В остальных разделах панель — только навигация:
   * список сессий, капсула «Новый чат» и поиск исчезают, отделы занимают
   * их место. Панель при этом та же — открывается свайпом от левого края.
   */
  chats?: boolean;
  /** Открытый раздел: строку помечаем, чтобы было видно, где ты находишься. */
  current?: string;
  /** Палец тащит панель: строки не должны принимать тапы, иначе свайп по
   *  названию сессии открывает её вместо закрытия панели. */
  frozen?: boolean;
}) {
  const insets = useSafeAreaInsets();
  // Высота нужна, чтобы клавиатура не вытолкнула весь список: в сплит-экране
  // или в ландшафте kb+8 может оказаться больше самой панели.
  const { height: screenH } = useWindowDimensions();
  const W = width;
  // Панель НЕ едет: она всегда стоит на своём месте под окном чата, и её
  // открывает не она сама, а уехавшее окно. Раньше панель выезжала слева —
  // из-за этого казалось, что она приходит из-за края, а не лежит снизу.
  const [modelsExpanded, setModelsExpanded] = useState(false);
  // Поиск живёт внутри панели: раньше каждый символ пересобирал весь
  // ChatScreen (3900 строк, пять шторок) — ввод заметно подтормаживал.
  const [q, setQ] = useState("");
  const pendingApprovals = useSyncExternalStore(subscribeApprovals, getPendingApprovals, getPendingApprovals);
  // Клавиатура: edge-to-edge Android не сжимает окно, поэтому поиск в футере
  // уезжал под IME. Поднимаем низ панели сами — на высоту клавиатуры.
  const [kb, setKb] = useState(0);
  // в сплит-экране и ландшафте kb+8 может оказаться больше самой панели —
  // ограничиваем, иначе список схлопнется в ноль и элементы наедут друг на друга
  const kbLift = Math.min(kb, Math.max(0, screenH - (insets.top + 18) - 160));
  useEffect(() => {
    const a = Keyboard.addListener("keyboardDidShow", (e) => setKb(e.endCoordinates.height));
    const b = Keyboard.addListener("keyboardDidHide", () => setKb(0));
    return () => { a.remove(); b.remove(); };
  }, []);

  const row = (icon: AppIconName, title: string, onPress: () => void, active?: boolean, sub?: string) => (
    <Pressable
      key={title}
      onPress={() => { Keyboard.dismiss(); onPress(); }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 16,
        minHeight: ROW_H,
        // Открытый раздел — серая плашка вокруг строки, как в рельсе на
        // планшете. Точка в конце строки читалась хуже: в панели и без неё
        // непонятно, где ты находишься.
        paddingHorizontal: 16,
        marginHorizontal: 6,
        marginVertical: 1,
        borderRadius: 14,
        backgroundColor: active
          ? theme.name === "dark"
            ? "rgba(255,255,255,0.07)"
            : "rgba(0,0,0,0.055)"
          : "transparent",
        opacity: pressed ? 0.55 : 1,
      })}
      accessibilityRole="button"
      accessibilityLabel={title}
    >
      <AppIcon name={icon} color={active ? theme.text : theme.text} size={22} />
      <View style={{ flex: 1 }}>
        <Text
          style={{
            color: theme.text,
            fontSize: 17,
            fontWeight: active ? "600" : "500",
            letterSpacing: -0.2,
          }}
        >
          {title}
        </Text>
        {sub ? (
          <Text numberOfLines={1} style={{ color: theme.dim, fontSize: 11, marginTop: 2, fontFamily: fonts.mono }}>
            {sub}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );

  // Панель показываем сразу, список сессий — когда окно уже уехало. Иначе на
  // открытии монтируется весь список (иконки, строки) посреди анимации.
  const [listOn, setListOn] = useState(false);
  // Номер открытия: по нему поле поиска пересоздаётся свёрнутым, но только
  // в момент открытия — на закрытии оно больше не схлопывается на глазах.
  const [searchSeq, setSearchSeq] = useState(0);
  useEffect(() => {
    if (visible) {
      setSearchSeq((n) => n + 1);
      setQ("");
      // если панель открыли при живой клавиатуре композера — она уже гаснет,
      // иначе пилюля стартует на высоте IME и прыгает вниз
      setKb(0);
      // 290 мс: окно уже на месте, строки появляются без «прыжка» из пустоты.
      const t = setTimeout(() => setListOn(true), 290);
      return () => clearTimeout(t);
    }
    // На закрытии снимаем список только ПОСЛЕ выезда окна: иначе вместо
    // сессий на глазах появлялись полоски-скелетона. Клавиатуру гасим сразу:
    // иначе фокус остаётся в невидимом поле поиска и перехватывает ввод.
    Keyboard.dismiss();
    const t = setTimeout(() => {
      setListOn(false);
      setModelsExpanded(false);
      setQ("");
    }, 320);
    return () => clearTimeout(t);
  }, [visible]);

  // Фильтр — тут, а не в ChatScreen: панель фильтрует свой список сама.
  // Фильтруем с задержкой 140 мс: иначе каждый символ пересобирал все строки
  // (иконки, SvgXml), и ввод заметно отставал от пальца.
  const [needle, setNeedle] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setNeedle(q.trim().toLowerCase()), 140);
    return () => clearTimeout(t);
  }, [q]);
  const shownSessions = needle ? sessions.filter((s) => (s.name ?? "").toLowerCase().includes(needle)) : sessions;
  const shownCron = needle ? cronSessions.filter((s) => (s.name ?? "").toLowerCase().includes(needle)) : cronSessions;

  const panelBody = (
    <>
            {/* Строка «Чаты» есть всегда — и внутри чатов тоже: иначе из
                чата навигации по разделам из панели не было, а в разделах
                не было возврата в чаты. */}
            {row("chat", "Чаты", () => onNavigate("Main"), current === "Main")}

            {DEPTS.map((d) => row(d.icon, d.title, () => onNavigate(d.route), current === d.route))}

            {!chats ? null : (<>
            {/* Модель — вторичная строка, без отдельной иконки отдела. */}
            <Pressable
              onPress={() => setModelsExpanded((v) => !v)}
              style={({ pressed }) => ({ minHeight: ROW_H, paddingHorizontal: 22, justifyContent: "center", opacity: pressed ? 0.55 : 1 })}
              accessibilityRole="button"
              accessibilityLabel={modelName}
            >
              <Text style={{ color: theme.dim, fontSize: 13 }}>{models.length ? "Модель · " + modelName : "Модель не выбрана"}</Text>
            </Pressable>
            {modelsExpanded && models.length === 0 && (
              <Text style={{ color: theme.mute, fontSize: 12.5, lineHeight: 18, paddingHorizontal: 22, paddingBottom: 10 }}>
                Своих моделей нет. Добавьте её в Настройках → Провайдеры.
              </Text>
            )}
            {modelsExpanded &&
              models.map((m) => {
                const on = currentModelName === m.modelName;
                return (
                  <Pressable
                    key={m.modelName}
                    onPress={() => onSelectModel(m)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      paddingHorizontal: 22,
                      paddingVertical: 10,
                      opacity: pressed ? 0.55 : 1,
                    })}
                  >
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: on ? theme.text : "transparent" }} />
                    <Text style={{ flex: 1, color: on ? theme.text : theme.dim, fontSize: 15 }}>{m.displayName}</Text>
                  </Pressable>
                );
              })}

            {visible && !listOn ? (
              <View style={{ paddingTop: 14 }}>
                {[186, 232, 154, 208, 172].map((w, i) => (
                  <View key={i} style={{ height: 44, paddingHorizontal: 22, justifyContent: "center" }}>
                    <Shimmer w={w} color={theme.card} delay={i * 90} />
                  </View>
                ))}
              </View>
            ) : null}
            {listOn && !!needle && !shownSessions.length && !shownCron.length && (
              <Text style={{ color: theme.mute, fontSize: 13.5, lineHeight: 20, paddingHorizontal: 22, paddingTop: 18 }}>
                Ничего не нашлось. Поиск идёт по названиям чатов.
              </Text>
            )}
            {listOn && [
              { key: "chats", title: "", list: shownSessions },
              { key: "cron", title: "Кроны", list: shownCron },
            ].map((section) => (
              <View key={section.key}>
                {!!section.title && !!section.list.length && (
                  <Text style={{ color: theme.mute, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.8, textTransform: "uppercase", paddingHorizontal: 22, paddingTop: 16, paddingBottom: 4 }}>
                    {section.title}
                  </Text>
                )}
                {section.list.map((s, si) => {
                  const on = s.id === activeId;
                  return (
                    <RowIn key={s.id} index={si}>
                    <Pressable
                      onPress={() => { Keyboard.dismiss(); onSelectSession(s.id); }}
                      // действия (переименовать / прикрепить / удалить) живут в
                      // мини-окне: держим строку — и открывается окно
                      onLongPress={(e: any) => {
                        const ne = e?.nativeEvent ?? {};
                        onSessionMenu?.(s, { x: ne.pageX ?? 0, y: ne.pageY ?? 0 });
                      }}
                      delayLongPress={320}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        minHeight: 44,
                        paddingHorizontal: 22,
                        opacity: pressed ? 0.55 : 1,
                      })}
                    >
                      {!!s.pinned && <AppIcon name="pin" color={theme.dim} size={14} />}
                      {!!s.cron && <AppIcon name="clock" color={theme.mute} size={14} />}
                      {streaming?.[s.id] ? <ApertureSpin size={13} color={theme.text} cycle={1080} min={0.14} /> : null}
                      <Text numberOfLines={1} style={{ flex: 1, color: on ? theme.text : theme.dim, fontSize: 15.5, fontWeight: on ? "600" : "400" }}>
                        {s.name}
                      </Text>
                      {pendingApprovals.some((p) => p.sessionId === s.id) && (
                        <View
                          accessibilityLabel={t("approval_badge")}
                          style={{
                            flexDirection: "row", alignItems: "center", gap: 4,
                            height: 19, paddingHorizontal: 6, borderRadius: 10,
                            borderWidth: 1, borderColor: theme.danger,
                          }}
                        >
                          <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: theme.danger }} />
                          <Text style={{ color: theme.danger, fontSize: 10, fontWeight: "600" }}>
                            {t("approval_badge_short")}
                          </Text>
                        </View>
                      )}
                    </Pressable>
                    </RowIn>
                  );
                })}
              </View>
            ))}
          </>)}
          </>
  );

  // ── Планшет: панель не выезжает, а стоит слева ─────────────────────
  // Свёрнутая — ровно столбец иконок, как просили: ни подписей, ни капсулы.
  return (
    <View
      pointerEvents="box-none"
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 4 }}
    >
        <Reanimated.View
          // Закрытая (и закрывающаяся) панель тапов не ловит: пока окно ещё
          // едет влево, полоса панели уже оголена — тап по ней переключал чат.
          pointerEvents={frozen ? "none" : visible ? "auto" : "none"}
          style={[{
            position: "absolute",
            top: 0,
            left: 0,
            bottom: 0,
            width: W,
            // как капсула ввода и кнопки моделей: панель на том же уровне
            // поверхности, поэтому в открытом виде заметно выделяется
            backgroundColor: theme.surface,
            overflow: "hidden",
            paddingTop: insets.top + 18,
            // при поднятой клавиатуре низ панели уходит вверх вместе с ней
            paddingBottom: kbLift > 0 ? kbLift + 8 : insets.bottom + 12,
          }]}
        >
          {/* Как в чате: капсула и поиск лежат поверх списка БЕЗ подложки,
              а под ними только короткий мягкий спад. Раньше здесь были
              сплошные блоки высотой 52/56 px — они и «съедали» место. */}
          <View style={{ flex: 1 }}>
            <ScrollView
              style={{ flex: 1 }}
              bounces={false}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={chats ? { paddingTop: 64, paddingBottom: 62 } : { paddingTop: 8, paddingBottom: 24 }}
            >
              {panelBody}
            </ScrollView>

            {!chats ? null : (<>
            {/* кромки: 36 px, 64 стопа — двухточечный градиент на OLED
                читался полосами, как и в шапке чата */}
            <LinearGradient
              pointerEvents="none"
              colors={fadeStops(theme.surface)}
              style={{ position: "absolute", top: 0, left: 0, right: 0, height: 50 }}
            />
            <LinearGradient
              pointerEvents="none"
              colors={fadeStopsDown(theme.surface)}
              style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: 44 }}
            />

            {/* Главное действие — белая капсула: стоит на месте, список уходит
                под неё, как переписка под капсулой ввода в чате. */}
            <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 22, right: 22 }}>
              <Pressable
                onPress={() => { Keyboard.dismiss(); onNewChat(); }}
                style={({ pressed }) => ({
                  height: 50,
                  borderRadius: 25,
                  backgroundColor: pressed ? theme.accentHi : theme.accent,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                })}
                accessibilityRole="button"
                accessibilityLabel={t("newSession")}
              >
                <AppIcon name="plus" color={theme.onAccent} size={18} />
                <Text numberOfLines={1} style={{ color: theme.onAccent, fontSize: 16, fontWeight: "600" }}>{t("newSession")}</Text>
              </Pressable>
            </View>

            {/* Поиск лежит поверх списка, над полосой настроек. */}
            <View pointerEvents="box-none" style={{ position: "absolute", bottom: FOOTER_H + 4, left: 22, right: 22 }}>
              <SearchFab key={`s${searchSeq}`} inline boxW={W - 12} value={q} onChange={setQ} />
            </View>
            </>)}

            {/* Шестерня — в потоке под списком: при прокрутке сессий настройки
                остаются на месте, а при поднятой клавиатуре уезжают вместе с
                панелью. На втором уровне (Доска, Провайдеры) подсвечен
                корень — Настройки. */}
            <View
              style={{
                height: FOOTER_H,
                backgroundColor: theme.surface,
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: theme.border,
                paddingHorizontal: 6,
              }}
            >
              <Pressable
                onPress={() => { Keyboard.dismiss(); onNavigate("Settings"); }}
                accessibilityRole="button"
                accessibilityLabel="Настройки"
                style={({ pressed }) => ({
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 16,
                  paddingHorizontal: 16,
                  borderRadius: 14,
                  backgroundColor: current === "Settings"
                    ? theme.name === "dark"
                      ? "rgba(255,255,255,0.07)"
                      : "rgba(0,0,0,0.055)"
                    : "transparent",
                  opacity: pressed ? 0.55 : 1,
                })}
              >
                <AppIcon name="settings" color={theme.text} size={22} />
                <Text style={{ color: theme.text, fontSize: 17, fontWeight: current === "Settings" ? "600" : "500", letterSpacing: -0.2 }}>
                  Настройки
                </Text>
              </Pressable>
            </View>
          </View>
        </Reanimated.View>
    </View>
  );
});
