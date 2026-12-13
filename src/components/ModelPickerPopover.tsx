import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Reanimated, {
  Easing as REasing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { AppIcon } from "../design-system/components/AppIcon";
import { StepSlider } from "./StepSlider";
import { REASONING_LABELS, ctxStepsFor, fmtTokens, type ModelPrefs } from "../core/modelPrefs";
import { fonts, type Theme } from "../theme/tokens";

type Model = {
  modelName: string;
  displayName?: string;
  providerName?: string;
  tier?: string;
};

const W = 300;
const HEAD = 44;
const ROW = 58;
const FOOT = 44;
const PAD = 6;
const LIST_MAX = 232;
const PICKED = "#2C2C31";

/** Деньги в шапке: копейки не показываем как ноль. */
function fmtUsd(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "$0";
  if (v < 0.01) return "<$0,01";
  return `$${v.toFixed(2).replace(".", ",")}`;
}

/**
 * Окно выбора модели — по макету v2 (model-picker-spec.md), ДВА окна.
 *
 * 1. Список: поверхность растёт из самой кнопки (её прямоугольник приходит в
 *    anchor, кнопка на время скрыта) — 118×40 → 300×N, r 26 → 20, верхний край
 *    неподвижен. Шапка 44 закрывает, строки 58, разделитель, две строки футера.
 * 2. Параметр: отдельная карточка под списком (right 12, +8), r 20, фон #202024.
 *    Одна карточка на оба параметра: тап по строке футера меняет её содержимое.
 */
export function ModelPickerPopover({
  open,
  models,
  current,
  onSelect,
  onClose,
  theme,
  anchor,
  screenW,
  prefs,
  onPrefs,
  onAdd,
  progress,
  maxCtx,
  reasoningOk,
  cost,
}: {
  open: boolean;
  models: Model[];
  current?: string;
  onSelect: (m: Model) => void;
  onClose: () => void;
  theme: Theme;
  anchor: { x: number; y: number; w: number; h: number };
  screenW: number;
  prefs: ModelPrefs;
  onPrefs: (p: ModelPrefs) => void;
  onAdd: () => void;
  /** прогресс морфа, общий с кнопкой: кнопка гаснет ровно на столько же */
  progress?: SharedValue<number>;
  /** Настоящее окно контекста из /models провайдера — верхняя ступень ползунка. */
  maxCtx?: number;
  /** Провайдер сообщил, что рассуждение не поддерживается. */
  reasoningOk?: boolean;
  /** Потрачено в этом чате, USD — показываем в шапке рядом с моделью. */
  cost?: number;
}) {
  const [lastParam, setLastParam] = useState<"reason" | "ctx" | null>(null);
  const [param, setParam] = useState<"reason" | "ctx" | null>(null);
  const [cardMounted, setCardMounted] = useState(false);
  const localP = useSharedValue(0);
  const p = progress ?? localP;
  const cardP = useSharedValue(0);

  const rows = models.length;
  const listH = rows > 4 ? LIST_MAX : Math.max(1, rows) * ROW;
  const winH = HEAD + PAD * 2 + listH + 1 + PAD + FOOT * 3 + 2;

  useEffect(() => {
    if (open) {
      // «всё закрыто» при каждом открытии: карточка параметра не помнит прошлый раз
      setParam(null);
      // рост из кнопки: чуть длиннее и с мягким «выходом», чтобы не дёргалось
      p.value = withTiming(1, { duration: 240, easing: REasing.bezier(0.16, 0.84, 0.24, 1) });
      return;
    }
    // закрытие: карточка уезжает первой, окно возвращается в кнопку
    setParam(null);
    p.value = withTiming(0, { duration: 180, easing: REasing.bezier(0.4, 0, 0.6, 1) });
  }, [open, p]);

  // окно не должно уезжать за правый край: прижимаем к экрану с полем 8,
  // иначе у кнопки у края половина окна оказывается за экраном
  useEffect(() => {
    if (param != null) {
      setLastParam(param);
      setCardMounted(true);
      cardP.value = withTiming(1, { duration: 210, easing: REasing.bezier(0.16, 0.84, 0.24, 1) });
      return;
    }
    cardP.value = withTiming(0, { duration: 130, easing: REasing.bezier(0.4, 0, 0.6, 1) });
    const id = setTimeout(() => setCardMounted(false), 180);
    return () => clearTimeout(id);
  }, [param, cardP]);

  const leftTo = Math.max(8, Math.min(anchor.x + anchor.w - W, screenW - W - 8));

  // ── Геометрия морфа ────────────────────────────────────────────────
  // Окно ВСЕГДА имеет конечные габариты (W × winH) и стоит на конечном месте
  // (leftTo, anchor.y). Из кнопки оно «растёт» только transform'ом: scale +
  // translate, посчитанными так, что при p=0 рамка ровно совпадает с
  // прямоугольником кнопки, а при p=1 — с конечным окном.
  //
  // Раньше здесь анимировались left / width / height. Это layout-свойства:
  // каждый кадр Yoga пересчитывал всю рамку вместе со ScrollView и строками,
  // и на телефоне, и на планшете окно дёргалось при открытии и закрытии.
  // transform и opacity живут на UI-потоке и раскладку не трогают вовсе.
  //
  // Геометрия при этом та же: left/width/height менялись линейно по p —
  // ровно это и даёт translate + scale относительно центра.
  const cxTo = leftTo + W / 2;
  const cyTo = anchor.y + winH / 2;
  const sx0 = Math.min(1, Math.max(0.001, anchor.w / W));
  const sy0 = Math.min(1, Math.max(0.001, anchor.h / winH));
  // смещение центра: из центра кнопки — в центр конечного окна
  const dx0 = anchor.x + anchor.w / 2 - cxTo;
  const dy0 = anchor.y + anchor.h / 2 - cyTo;

  const win = useAnimatedStyle(() => {
    const q = p.value;
    // translate применяется после scale (порядок в массиве), поэтому
    // коэффициент (1 - q) — в экранных пикселях, без масштабирования
    return {
      transform: [
        { translateX: dx0 * (1 - q) },
        { translateY: dy0 * (1 - q) },
        { scaleX: sx0 + (1 - sx0) * q },
        { scaleY: sy0 + (1 - sy0) * q },
      ],
    };
  });
  const shell = useAnimatedStyle(() => ({ opacity: p.value > 0.001 ? 1 : 0 }));
  const body = useAnimatedStyle(() => ({ opacity: p.value * p.value }));
  // список и нижняя панель поднимаются вместе с ростом окна, а не появляются готовыми
  const listRise = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - p.value) * 14 }] }));
  const footRise = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - p.value) * 22 }] }));
  // карточка выезжает из-под окна: чуть вверх + проявляется
  const card = useAnimatedStyle(() => ({
    opacity: cardP.value,
    transform: [{ translateY: (1 - cardP.value) * -12 }, { scale: 0.96 + 0.04 * cardP.value }],
  }));

  const cur = models.find((m) => m.modelName === current);
  // Верхняя ступень — реальное окно модели от провайдера, а не 200K «на глаз».
  const ctxSteps = ctxStepsFor(maxCtx);
  const ctxIdx = Math.max(0, ctxSteps.steps.findIndex((c) => c >= prefs.ctx));
  // Модели, которые не умеют совсем без размышлений: ползунок не врёт «Выкл»,
  // первый шаг называется «Минимум» — именно его и отправляем.
  const cannotOff = /gemini-(3|4)|gemini-2\.5-pro|gpt-5|(^|\/)o[134](-|$)/i.test(cur?.modelName ?? "");
  const reasonLabels = reasoningOk === false
    ? ["Выкл"]
    : cannotOff
      ? ["Минимум", "Низкое", "Среднее", "Высокое"]
      : REASONING_LABELS;

  return (
    <Reanimated.View
      collapsable={false}
      style={[StyleSheet.absoluteFill, { zIndex: 30 }, shell]}
      pointerEvents={open ? "box-none" : "none"}
    >
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Закрыть выбор модели" />

      {/* ── окно 1: список ── */}
      <Reanimated.View
        collapsable={false}
        style={[
          {
            position: "absolute", top: anchor.y, left: leftTo,
            // конечные габариты сразу: раскладка считается один раз, а «рост из
            // кнопки» делает transform. Стартовый transform тут же — пока
            // Reanimated не применил стиль (на Android это кадр-два), окно уже
            // стоит на кнопке и не мелькает во весь экран.
            width: W, height: winH, borderRadius: 20,
            backgroundColor: theme.surface2, overflow: "hidden",
            transform: [
              { translateX: dx0 },
              { translateY: dy0 },
              { scaleX: sx0 },
              { scaleY: sy0 },
            ],
          },
          win,
        ]}
      >
        <Pressable
          onPress={onClose}
          style={{ height: HEAD, flexDirection: "row", alignItems: "center", paddingHorizontal: 14, gap: 8 }}
          accessibilityLabel="Закрыть выбор модели"
        >
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.accent }} />
          <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: 14, fontFamily: fonts.sansDemi }}>
            {cur?.displayName ?? "Модель"}
          </Text>
          {cost != null && cost > 0 ? (
            <Text style={{ color: theme.text, fontSize: 13, fontFamily: fonts.mono, marginRight: 2 }}>
              {fmtUsd(cost)}
            </Text>
          ) : null}
          <AppIcon name="chevron-down" size={14} color={theme.dim} />
        </Pressable>

        <Reanimated.View style={[{ flex: 1 }, body]}>
          <Reanimated.View style={listRise}>
          <View style={{ paddingHorizontal: PAD }}>
            <ScrollView style={{ height: listH }} showsVerticalScrollIndicator={false}>
              {models.length === 0 ? (
                <Text style={{ color: theme.dim, fontSize: 13, paddingVertical: 16, paddingHorizontal: 8 }}>
                  Модели не подключены
                </Text>
              ) : (
                models.map((m) => {
                  const on = m.modelName === current;
                  const meta = m.providerName ?? m.tier ?? "";
                  return (
                    <Pressable
                      key={m.modelName}
                      onPress={() => onSelect(m)}
                      style={({ pressed }) => ({
                        height: ROW,
                        borderRadius: 14,
                        paddingHorizontal: 12,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        backgroundColor: on || pressed ? PICKED : "transparent",
                      })}
                      accessibilityRole="button"
                      accessibilityLabel={m.displayName ?? m.modelName}
                    >
                      <View style={{ flex: 1 }}>
                        <Text
                          numberOfLines={1}
                          style={{ color: theme.text, fontSize: 15.5, fontFamily: fonts.sansMedium, letterSpacing: -0.1 }}
                        >
                          {m.displayName ?? m.modelName}
                        </Text>
                        {meta ? (
                          <Text
                            numberOfLines={1}
                            style={{ color: theme.mute, fontSize: 11, marginTop: 2, fontFamily: fonts.mono }}
                          >
                            {meta}
                          </Text>
                        ) : null}
                      </View>
                      {on ? <AppIcon name="check" size={18} color={theme.text} /> : null}
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </View>
          </Reanimated.View>

          <Reanimated.View style={footRise}>
          <View style={{ height: 1, backgroundColor: PICKED, marginHorizontal: PAD }} />

          <View style={{ paddingHorizontal: PAD, paddingTop: PAD, paddingBottom: 2 }}>
            {([
              ["reason", "Рассуждение", reasonLabels[prefs.reasoning] ?? "Выкл"],
              ["ctx", "Контекст", ctxSteps.labels[ctxIdx]],
            ] as const).map(([key, label, val]) => {
              const on = param === key;
              return (
                <Pressable
                  key={key}
                  onPress={() => setParam((p) => (p === key ? null : key))}
                  style={({ pressed }) => ({
                    height: FOOT,
                    borderRadius: 12,
                    paddingHorizontal: 12,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    backgroundColor: on || pressed ? PICKED : "transparent",
                  })}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                >
                  <Text style={{ flex: 1, color: on ? theme.text : theme.dim, fontSize: 14 }}>{label}</Text>
                  <Text style={{ color: theme.text, fontSize: 14 }}>{val}</Text>
                  <AppIcon name={on ? "chevron-down" : "chevron-right"} size={12} color={theme.mute} />
                </Pressable>
              );
            })}

            <View style={{ height: 1, backgroundColor: PICKED, marginHorizontal: 6, marginTop: 4 }} />
            <Pressable
              onPress={() => {
                onClose();
                onAdd();
              }}
              style={({ pressed }) => ({
                height: FOOT,
                borderRadius: 12,
                paddingHorizontal: 12,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                backgroundColor: pressed ? PICKED : "transparent",
              })}
              accessibilityRole="button"
              accessibilityLabel="Добавить провайдера и модель"
            >
              <AppIcon name="plus" size={14} color={theme.dim} />
              <Text style={{ color: theme.dim, fontSize: 14 }}>Свой провайдер и модель</Text>
            </Pressable>
          </View>
          </Reanimated.View>
        </Reanimated.View>
      </Reanimated.View>

      {/* ── окно 2: параметр, только когда строка открыта ── */}
      {cardMounted ? (
      <Reanimated.View
        pointerEvents={param != null ? "auto" : "none"}
        style={[card, {
          position: "absolute",
          left: leftTo,
          top: anchor.y + winH + 8,
          width: W,
          borderRadius: 20,
          backgroundColor: theme.surface2,
          paddingTop: 12,
          paddingBottom: 12,
          overflow: "hidden",
          shadowColor: "#000",
          shadowOpacity: 0.45,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 12 },
          elevation: 12,
        }]}
      >
        {(param ?? lastParam) === "reason" ? (
          <View style={{ paddingHorizontal: 14 }}>
            <StepSlider
              caption="Рассуждение"
              steps={[...reasonLabels]}
              index={Math.min(prefs.reasoning, reasonLabels.length - 1)}
              value={reasonLabels[prefs.reasoning] ?? "Выкл"}
              note={
                reasoningOk === false
                  ? "Провайдер не заявляет рассуждение для этой модели"
                  : "Больше шагов — дольше ответ"
              }
              color={theme.text}
              text={theme.text}
              dim={theme.dim}
              onCommit={(i) => onPrefs({ ...prefs, reasoning: i as ModelPrefs["reasoning"] })}
            />
          </View>
        ) : (
          <View style={{ paddingHorizontal: 14 }}>
            <StepSlider
              caption="Контекст"
              steps={[...ctxSteps.labels]}
              index={ctxIdx}
              value={ctxSteps.labels[ctxIdx] ?? ""}
              labelsMode="ends"
              color={theme.text}
              text={theme.text}
              dim={theme.dim}
              onCommit={(i) => onPrefs({ ...prefs, ctx: ctxSteps.steps[i] })}
              note={
                maxCtx
                  ? `Максимум модели — ${fmtTokens(maxCtx)}; при заполнении сжимаю в сводку`
                  : "Провайдер не сообщил окно; при заполнении сжимаю в сводку"
              }
            />
          </View>
        )}
      </Reanimated.View>
      ) : null}
    </Reanimated.View>
  );
}
