/**
 * Карточка правки файла: свёрнутая строка (мини-карта изменений + счётчики)
 * раскрывается в дифф по месту правки.
 *
 * Зачем: раньше после edit_file/write_file в чате появлялось «выполняю
 * edit_file», а чтобы понять, что изменилось, человек шёл смотреть файл — или
 * просил модель показать код, и та вываливала его простынёй. Здесь место
 * правки видно сразу, а файла в чате нет.
 *
 * Цвета — только системные: удаление кровью, добавление белой подложкой.
 * Зелёного нет: в КРОВИ цвет один.
 */
import React, { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { AppIcon } from "../../design-system/components/AppIcon";
import { fonts } from "../../theme/tokens";
import { diffForTool, minimap, type DiffRow } from "../../core/diff";

const TICK_COLOR = {
  ctx: "#2a2a2e",
  add: "rgba(255,255,255,0.92)",
  del: "#FF3B30",
} as const;

function Ticks({ rows, theme }: { rows: DiffRow[]; theme: any }) {
  const kinds = minimap(rows, 8);
  if (kinds.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 2, height: 12 }}>
      {kinds.map((k, i) => (
        <View
          key={i}
          style={{
            width: 3,
            height: 12,
            borderRadius: 1,
            backgroundColor: k === "del" ? theme.danger : k === "add" ? TICK_COLOR.add : TICK_COLOR.ctx,
          }}
        />
      ))}
    </View>
  );
}

function CodeRow({ row, theme, showNo }: { row: DiffRow; theme: any; showNo: boolean }) {
  const del = row.kind === "del";
  const add = row.kind === "add";
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: del ? "rgba(255,59,48,0.07)" : add ? "rgba(255,255,255,0.05)" : "transparent",
        paddingVertical: 1,
      }}
    >
      {del ? <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 2, backgroundColor: theme.danger }} /> : null}
      {add ? (
        <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 2, backgroundColor: "rgba(255,255,255,0.65)" }} />
      ) : null}
      {showNo ? (
      <Text
        style={{
          width: 34,
          textAlign: "right",
          paddingRight: 8,
          fontSize: 10.5,
          fontFamily: fonts.mono,
          color: theme.mute,
          opacity: 0.75,
        }}
      >
        {row.newNo ?? row.oldNo ?? ""}
      </Text>
      ) : null}
      <Text
        style={{
          width: 10,
          // Без номеров строк знак прилипал к цветной полоске слева.
          marginLeft: showNo ? 0 : 8,
          fontSize: 11.5,
          fontFamily: fonts.mono,
          color: del ? theme.danger : theme.mute,
        }}
      >
        {del ? "−" : add ? "+" : ""}
      </Text>
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          paddingRight: 12,
          fontSize: 11.5,
          lineHeight: 17,
          fontFamily: fonts.mono,
          color: del ? theme.danger : add ? theme.codeText : theme.dim,
        }}
      >
        {row.text}
      </Text>
    </View>
  );
}

export function DiffCard({
  name,
  args,
  state,
  theme,
  onOpen,
  bare,
  labels,
  initialOpen,
}: {
  name: string;
  args?: string;
  state: "loading" | "done" | "error";
  theme: any;
  onOpen?: () => void;
  bare?: boolean;
  /** Подписи из i18n (иначе — русские по умолчанию). */
  labels?: { unchanged: (n: number) => string; showAll: string; collapse: string; fresh: string };
  /** Лаборатория: карточка сразу раскрыта. */
  initialOpen?: boolean;
}) {
  const L = labels ?? {
    unchanged: (n: number) => `ещё ${n} стр. без изменений`,
    showAll: "показать всё",
    collapse: "свернуть",
    fresh: "новый файл",
  };
  const [open, setOpen] = useState(!!initialOpen);
  const [showAll, setShowAll] = useState(false);
  // Потолок строк: обычный показ — 400, «показать всё» — без практического лимита.
  const diff = useMemo(() => diffForTool(name, args, showAll ? 4000 : 400), [name, args, showAll]);
  const spin = useSharedValue(0);

  if (!diff || (diff.added === 0 && diff.removed === 0)) return null;

  const toggle = () => {
    const next = !open;
    setOpen(next);
    spin.value = withTiming(next ? 90 : 0, { duration: 180, easing: Easing.out(Easing.cubic) });
  };
  const chev = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value}deg` }] }));

  const file = diff.path.split("/").filter(Boolean);
  const fileName = file[file.length - 1] || diff.path || name;
  const dir = file.length > 1 ? file.slice(0, -1).join("/") : "";

  // Новый файл целиком в чат не вываливаем: 12 строк и «показать всё».
  const limit = diff.fresh && !showAll ? 12 : diff.rows.length;
  const rows = diff.rows.slice(0, limit);
  const moreRows = diff.rows.length - rows.length;

  const icon = diff.fresh ? "file" : "edit";

  return (
    <Animated.View
      layout={open ? LinearTransition.duration(180) : undefined}
      style={{ alignSelf: bare ? "stretch" : "flex-start", maxWidth: bare ? "100%" : "92%", marginBottom: 2 }}
    >
      <Pressable
        onPress={toggle}
        onLongPress={onOpen}
        delayLongPress={450}
        accessibilityRole="button"
        accessibilityLabel={`${fileName}: +${diff.added} −${diff.removed}`}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingVertical: bare ? 5 : 6,
          opacity: pressed ? 0.55 : 1,
        })}
      >
        <AppIcon name={icon as any} size={15} color={state === "error" ? theme.danger : theme.dim} />
        <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.mono, color: theme.text, flexShrink: 1 }}>
          {fileName}
        </Text>
        {dir ? (
          <Text numberOfLines={1} style={{ fontSize: 11, fontFamily: fonts.mono, color: theme.mute, flexShrink: 1 }}>
            {dir}
          </Text>
        ) : null}
        <View style={{ flex: 1, minWidth: 8 }} />
        <Ticks rows={rows} theme={theme} />
        {diff.added > 0 ? (
          <Text style={{ fontSize: 11.5, fontFamily: fonts.mono, color: theme.text }}>+{diff.added}</Text>
        ) : null}
        {diff.removed > 0 ? (
          <Text style={{ fontSize: 11.5, fontFamily: fonts.mono, color: theme.danger }}>−{diff.removed}</Text>
        ) : null}
        <Animated.View style={chev}>
          <AppIcon name="chevron-right" size={13} color={theme.mute} />
        </Animated.View>
      </Pressable>

      {open ? (
        <Animated.View
          entering={FadeIn.duration(150)}
          style={{
            marginTop: 4,
            marginLeft: 23,
            backgroundColor: theme.codeBg,
            borderRadius: 12,
            paddingVertical: 6,
            overflow: "hidden",
          }}
        >
          {diff.fresh ? (
            <Text style={{ paddingHorizontal: 12, paddingBottom: 4, fontSize: 10, letterSpacing: 0.6, fontFamily: fonts.mono, color: theme.mute, textTransform: "uppercase" }}>
              {L.fresh}
            </Text>
          ) : null}
          {rows.map((r, i) => (
            <CodeRow key={i} row={r} theme={theme} showNo={diff.fresh} />
          ))}
          {diff.hidden > 0 ? (
            <Text style={{ paddingHorizontal: 12, paddingTop: 6, fontSize: 11, fontFamily: fonts.mono, color: theme.mute }}>
              {L.unchanged(diff.hidden)}
            </Text>
          ) : null}
          {diff.hiddenChanges + moreRows > 0 ? (
            <Pressable onPress={() => setShowAll((v) => !v)} style={{ paddingHorizontal: 12, paddingTop: 6 }}>
              <Text style={{ fontSize: 11, fontFamily: fonts.mono, color: theme.text }}>
                {showAll ? L.collapse : `${L.showAll} (+${diff.hiddenChanges + moreRows})`}
              </Text>
            </Pressable>
          ) : null}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}
