/**
 * confirm.ts — одно подтверждение на все разрушительные действия.
 *
 * Раньше часть кнопок удаляла данные сразу в один тап (MCP-сервер, вебхук,
 * карточка канбана, счётчики токенов, автозадача), а часть спрашивала.
 * Теперь правило одно: удаление всегда идёт через этот helper.
 */
import { Alert, Platform } from "react-native";

export function confirmDangerous(
  title: string,
  message: string,
  onConfirm: () => void | Promise<void>,
  confirmLabel = "Удалить",
  cancelLabel = "Отмена",
): void {
  // React Native Web делает Alert.alert пустышкой; без confirm кнопка удаления
  // на web молча ничего не делает. На устройстве остаётся нативный Alert.
  if (Platform.OS === "web") {
    if (typeof window !== "undefined" && window.confirm(`${title}\n\n${message}`)) {
      void onConfirm();
    }
    return;
  }
  Alert.alert(title, message, [
    { text: cancelLabel, style: "cancel" },
    { text: confirmLabel, style: "destructive", onPress: () => void onConfirm() },
  ]);
}
