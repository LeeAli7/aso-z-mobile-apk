/**
 * TurnSheets — два окна одного вида: код и цепочка хода.
 *
 * Оба на DetailSheet (два положения: полу и 80%), оба без «окна в окне»:
 * заголовок в градиенте сверху, содержимое скроллится под ним.
 *
 * Код: добавленные строки зелёные, удалённые красные, копирование — в шапке.
 * Цепочка: вертикальный путь сверху вниз, текущий шаг пульсирует точкой.
 */
import React from "react";
import { Pressable, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { DetailSheet } from "../design-system/components/DetailSheet";
import { AppIcon } from "../design-system/components/AppIcon";
import { fonts } from "../theme/tokens";
import { diffForTool, type DiffRow } from "../core/diff";

const ADD_BG = "rgba(51,194,106,0.09)";
const ADD_FG = "#8fe8b4";
const DEL_BG = "rgba(255,69,58,0.09)";
const DEL_FG = "#ff9a92";

function IconBtn({
  name,
  onPress,
  active,
  theme,
  label,
}: {
  name: any;
  onPress: () => void | Promise<void>;
  active?: boolean;
  theme: any;
  label: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={10}
      accessibilityLabel={label}
      style={({ pressed }) => ({
        width: 32,
        height: 32,
        borderRadius: 16,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: active ? theme.surface2 : "transparent",
        opacity: pressed ? 0.5 : 1,
      })}
    >
      <AppIcon name={name} size={17} color={active ? theme.text : theme.dim} />
    </Pressable>
  );
}

function CopyBtn({ text, theme }: { text: string; theme: any }) {
  const [done, setDone] = React.useState(false);
  return (
    <IconBtn
      theme={theme}
      label={done ? "Скопировано" : "Копировать"}
      name={done ? "check" : "copy"}
      onPress={async () => {
        try {
          await Clipboard.setStringAsync(text);
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        } catch {}
      }}
    />
  );
}

/** Строка диффа: номер, знак, текст. Цвет — только для изменения. */
function Row({ row, theme, wrap }: { row: DiffRow; theme: any; wrap: boolean }) {
  const add = row.kind === "add";
  const del = row.kind === "del";
  const no = add ? row.newNo : del ? row.oldNo : row.newNo ?? row.oldNo;
  return (
    <View
      style={{
        flexDirection: "row",
        backgroundColor: add ? ADD_BG : del ? DEL_BG : "transparent",
        paddingVertical: 1,
      }}
    >
      <Text style={{ width: 34, textAlign: "right", marginRight: 10, color: add ? "#2f7d4d" : del ? "#8a3a35" : theme.mute, fontSize: 11, fontFamily: fonts.mono, lineHeight: 19 }}>
        {no ?? ""}
      </Text>
      <Text
        selectable
        numberOfLines={wrap ? undefined : 1}
        style={{
          flex: 1,
          color: add ? ADD_FG : del ? DEL_FG : "#b9b9c0",
          fontSize: 11.5,
          lineHeight: 19,
          fontFamily: fonts.mono,
        }}
      >
        {row.text || " "}
      </Text>
    </View>
  );
}

export function CodeSheet({
  visible,
  onClose,
  name,
  args,
  title,
  subtitle,
  fallback,
  theme,
}: {
  visible: boolean;
  onClose: () => void;
  name?: string;
  args?: string;
  title: string;
  subtitle?: string;
  /** Не дифф (команда, вывод): простой текст моно. */
  fallback?: string;
  theme: any;
}) {
  const [wrap, setWrap] = React.useState(true);
  const d = name && args ? diffForTool(name, args, 4000) : null;
  const rows = d?.rows ?? [];
  const copyText = d
    ? rows.filter((r) => r.kind !== "del").map((r) => r.text).join("\n")
    : fallback ?? "";
  const sub = subtitle ?? (d ? `${d.path} · +${d.added} −${d.removed}` : undefined);

  return (
    <DetailSheet
      visible={visible}
      onClose={onClose}
      title={title}
      subtitle={sub}
      action={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <IconBtn
            name="wrap"
            active={wrap}
            theme={theme}
            label={wrap ? "Без переноса строк" : "Переносить длинные строки"}
            onPress={() => setWrap((v) => !v)}
          />
          {copyText ? <CopyBtn text={copyText} theme={theme} /> : null}
        </View>
      }
    >
      {d ? (
        <View style={{ marginHorizontal: -4 }}>
          {rows.map((r, i) => (
            <Row key={i} row={r} theme={theme} wrap={wrap} />
          ))}
        </View>
      ) : (
        <Text selectable style={{ color: "#b9b9c0", fontSize: 12, lineHeight: 19, fontFamily: fonts.mono }}>
          {fallback ?? ""}
        </Text>
      )}
    </DetailSheet>
  );
}

/** Значок шага: лампочка — размышление, терминал — команда, файл — правка. */
const STEP_ICON: Record<string, any> = {
  think: "bulb",
  cmd: "terminal",
  file: "file",
  read: "eye",
  search: "search",
  other: "circle",
};

/** Один шаг цепочки: значок + заголовок и суть, между ними рельс. */
function Step({
  label,
  detail,
  state,
  kind = "other",
  last,
  theme,
  onPress,
}: {
  label: string;
  detail?: string;
  state: "done" | "live" | "idle";
  kind?: string;
  last?: boolean;
  theme: any;
  onPress?: () => void;
}) {
  const live = state === "live";
  const done = state === "done";
  return (
    <View style={{ flexDirection: "row", gap: 12 }}>
      <View style={{ width: 26, alignItems: "center" }}>
        <View
          style={{
            width: 26,
            height: 26,
            borderRadius: 13,
            borderWidth: 1,
            borderColor: live ? theme.text : theme.border,
            backgroundColor: live ? "rgba(255,255,255,0.10)" : "transparent",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <AppIcon
            name={STEP_ICON[kind] ?? "circle"}
            size={13}
            color={live ? theme.text : done ? theme.dim : theme.mute}
          />
        </View>
        {!last ? <View style={{ flex: 1, width: 1, backgroundColor: theme.border, marginTop: 4 }} /> : null}
      </View>
      <Pressable
        disabled={!onPress}
        onPress={onPress}
        style={({ pressed }) => ({ flex: 1, paddingBottom: last ? 0 : 16, paddingTop: 3, opacity: pressed ? 0.55 : 1 })}
      >
        <Text style={{ color: live ? theme.text : theme.dim, fontSize: 13.5, lineHeight: 19 }} numberOfLines={2}>
          {label}
        </Text>
        {detail ? (
          <Text numberOfLines={2} style={{ color: theme.mute, fontSize: 10.5, fontFamily: fonts.mono, marginTop: 2 }}>
            {detail}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

export function ChainSheet({
  visible,
  onClose,
  steps,
  theme,
  subtitle,
}: {
  visible: boolean;
  onClose: () => void;
  steps: {
    label: string;
    detail?: string;
    state: "done" | "live" | "idle";
    kind?: string;
    onPress?: () => void;
  }[];
  theme: any;
  subtitle?: string;
}) {
  return (
    <DetailSheet visible={visible} onClose={onClose} title="Ход агента" subtitle={subtitle} half={0.5}>
      {steps.map((s, i) => (
        <Step key={i} {...s} last={i === steps.length - 1} theme={theme} />
      ))}
    </DetailSheet>
  );
}
