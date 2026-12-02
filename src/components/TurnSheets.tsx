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

function CopyBtn({ text, theme }: { text: string; theme: any }) {
  const [done, setDone] = React.useState(false);
  return (
    <Pressable
      onPress={async () => {
        try {
          await Clipboard.setStringAsync(text);
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        } catch {}
      }}
      hitSlop={8}
      style={({ pressed }) => ({
        height: 30,
        paddingHorizontal: 12,
        borderRadius: 15,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        borderWidth: 1,
        borderColor: theme.border,
        opacity: pressed ? 0.6 : 1,
      })}
      accessibilityLabel="Копировать код"
    >
      <AppIcon name={done ? "check" : "copy"} size={13} color={done ? theme.text : theme.dim} />
      <Text style={{ color: done ? theme.text : theme.dim, fontSize: 11.5, fontFamily: fonts.sansMedium }}>
        {done ? "Скопировано" : "Копировать"}
      </Text>
    </Pressable>
  );
}

/** Строка диффа: номер, знак, текст. Цвет — только для изменения. */
function Row({ row, theme }: { row: DiffRow; theme: any }) {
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
      action={copyText ? <CopyBtn text={copyText} theme={theme} /> : undefined}
    >
      {d ? (
        <View style={{ marginHorizontal: -4 }}>
          {rows.map((r, i) => (
            <Row key={i} row={r} theme={theme} />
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

/** Один шаг цепочки: точка на рельсе + заголовок и суть. */
function Step({
  label,
  detail,
  state,
  last,
  theme,
}: {
  label: string;
  detail?: string;
  state: "done" | "live" | "idle";
  last?: boolean;
  theme: any;
}) {
  return (
    <View style={{ flexDirection: "row", gap: 12 }}>
      <View style={{ width: 15, alignItems: "center" }}>
        <View
          style={{
            width: 15,
            height: 15,
            borderRadius: 8,
            marginTop: 1,
            borderWidth: 1,
            borderColor: state === "done" ? "#2f7d4d" : state === "live" ? theme.text : theme.border,
            backgroundColor: state === "done" ? "rgba(51,194,106,0.16)" : state === "live" ? "rgba(255,255,255,0.10)" : "transparent",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {state === "done" ? <AppIcon name="check" size={8} color={ADD_FG} /> : null}
          {state === "live" ? <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: theme.text }} /> : null}
        </View>
        {!last ? <View style={{ flex: 1, width: 1, backgroundColor: theme.border, marginTop: 2 }} /> : null}
      </View>
      <View style={{ flex: 1, paddingBottom: last ? 0 : 18 }}>
        <Text style={{ color: theme.text, fontSize: 13.5, lineHeight: 19 }} numberOfLines={2}>
          {label}
        </Text>
        {detail ? (
          <Text numberOfLines={2} style={{ color: theme.mute, fontSize: 10.5, fontFamily: fonts.mono, marginTop: 3 }}>
            {detail}
          </Text>
        ) : null}
      </View>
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
  steps: { label: string; detail?: string; state: "done" | "live" | "idle" }[];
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
