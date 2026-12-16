/**
 * StorageBanner — «нет доступа к ASO» / «хранилище недоступно».
 *
 * denied показываем только когда система правда отказала (нет «Все файлы»
 * или EACCES/EPERM). Любая другая ошибка — unavailable: тогда в баннере
 * виден сырой текст, чтобы причину было видно без консоли. Не молчим пустой
 * памятью: говорим, что именно не читается, и даём кнопку.
 */
import React from "react";
import { Pressable, Text, View } from "react-native";
import { AppIcon } from "../design-system/components/AppIcon";
import { fonts } from "../theme/tokens";
import { useApp } from "../store/AppStore";
import { refreshStorageStatus, requestStorageAccess, useStorageStatus } from "../core/storage";

export function StorageBanner({ top, inset = 12 }: { top: number; inset?: number }) {
  const { theme } = useApp();
  const status = useStorageStatus();
  if (!status || (status.state !== "denied" && status.state !== "unavailable")) return null;

  const denied = status.state === "denied";

  return (
    <View
      style={{
        position: "absolute",
        top,
        left: inset,
        right: inset,
        zIndex: 19,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: theme.surface,
        paddingHorizontal: 14,
        paddingVertical: 12,
      }}
      accessibilityRole="alert"
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <AppIcon name="folder" size={16} color={theme.danger} />
        <Text style={{ flex: 1, color: theme.text, fontSize: 14, fontFamily: fonts.sansDemi }}>
          {denied ? "Нет доступа к файлам ASO" : "Хранилище недоступно"}
        </Text>
      </View>
      <Text style={{ color: theme.dim, fontSize: 12.5, lineHeight: 18, marginTop: 6 }}>
        {denied
          ? `${status.message}. Память, навыки и проекты сейчас не читаются — агент работает без них.`
          : status.message}
      </Text>
      {!denied && !!status.detail && (
        <Text selectable style={{ color: theme.mute, fontSize: 10.5, lineHeight: 15, fontFamily: fonts.mono, marginTop: 6 }}>
          {status.detail}
        </Text>
      )}
      <Pressable
        onPress={() => (denied ? void requestStorageAccess() : void refreshStorageStatus(true))}
        accessibilityRole="button"
        accessibilityLabel={denied ? "Вернуть доступ к файлам" : "Проверить хранилище снова"}
        style={({ pressed }) => ({
          alignSelf: "flex-start",
          marginTop: 10,
          paddingHorizontal: 14,
          paddingVertical: 8,
          borderRadius: 999,
          backgroundColor: pressed ? theme.surface2 : theme.bg,
          borderWidth: 1,
          borderColor: theme.border,
        })}
      >
        <Text style={{ color: theme.text, fontSize: 13, fontFamily: fonts.sansDemi }}>
          {denied ? "Вернуть доступ" : "Проверить снова"}
        </Text>
      </Pressable>
    </View>
  );
}
