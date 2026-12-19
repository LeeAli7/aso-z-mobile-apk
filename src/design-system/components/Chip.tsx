/**
 * Chip — маленькая кнопка-тег (быстрые действия, фильтры).
 */
import React from "react";
import { Pressable, Text } from "react-native";
import { useApp } from "../../store/AppStore";
import { radii } from "../tokens";

export function Chip({
  label,
  onPress,
  active,
  disabled,
  accessibilityLabel,
}: {
  label: string;
  onPress?: () => void;
  active?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const { theme } = useApp();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!active, disabled: !!disabled }}
      android_ripple={{ color: theme.ripple, borderless: false }}
      style={({ pressed }) => ({
        minHeight: 44,
        minWidth: 44,
        paddingHorizontal: 12,
        paddingVertical: 7,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: radii.pill,
        borderWidth: 1,
        borderColor: active ? theme.accent : theme.border,
        backgroundColor: active ? theme.accentDim : theme.surface,
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      <Text style={{ color: active ? theme.accentHi : theme.dim, fontSize: 12, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}
