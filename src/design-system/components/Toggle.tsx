/**
 * Переключатель в стиле «КРОВЬ».
 * Системный Switch на Android и в web рисовал зелёный/бирюзовый трек —
 * это выходило из палитры (белый, чёрный, красный). Здесь:
 * включено — белая капсула с чёрной точкой, выключено — серая капсула.
 * Тач-таргет 44×44 по регламенту.
 */
import React, { useEffect, useRef } from "react";
import { Animated, Pressable } from "react-native";

export default function Toggle({
  value,
  onChange,
  theme,
  accessibilityLabel,
  disabled,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  theme: any;
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  const fade = useRef(new Animated.Value(disabled ? 0.45 : 1)).current;
  const progress = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    Animated.spring(fade, {
      toValue: disabled ? 0.45 : 1,
      useNativeDriver: true,
      speed: 18,
      bounciness: 0,
    }).start();
  }, [disabled, fade]);
  useEffect(() => {
    Animated.spring(progress, {
      toValue: value ? 1 : 0,
      useNativeDriver: false,
      speed: 18,
      bounciness: 2,
    }).start();
  }, [value, progress]);
  const trackColor = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [theme.surface2, theme.text],
  });
  const knobColor = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [theme.mute, theme.onAccent],
  });
  const knobX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 14],
  });
  return (
    <Pressable
      onPress={() => onChange(!value)}
      disabled={disabled}
      hitSlop={10}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: !!disabled }}
      accessibilityLabel={accessibilityLabel}
      style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
    >
      <Animated.View style={{ opacity: fade }}>
        <Animated.View
          style={{
            width: 40,
            height: 24,
            borderRadius: 12,
            backgroundColor: trackColor,
            borderWidth: 1,
            borderColor: trackColor,
            justifyContent: "center",
            paddingHorizontal: 3,
          }}
        >
          <Animated.View
            style={{
              width: 18,
              height: 18,
              borderRadius: 9,
              backgroundColor: knobColor,
              transform: [{ translateX: knobX }],
            }}
          />
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
}
