import React from "react";
import { View } from "react-native";
import FontAwesome5 from "@expo/vector-icons/FontAwesome5";
import type { McpCatalogEntry } from "../core/mcpCatalog";

/**
 * Иконка сервера из каталога: цветная плитка + белый/контрастный бренд-глиф.
 * Размер задаётся по месту: 32 в списке серверов, 38 в каталоге.
 */
export function McpCatalogIcon({
  entry,
  size = 36,
  borderColor,
}: {
  entry: McpCatalogEntry;
  size?: number;
  borderColor?: string;
}) {
  return (
    <View
      accessible={false}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        backgroundColor: entry.color,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: borderColor ? 1 : 0,
        borderColor,
      }}
    >
      <FontAwesome5
        name={entry.icon as any}
        size={Math.round(size * 0.45)}
        color={entry.iconColor ?? "#FFFFFF"}
        solid
      />
    </View>
  );
}
