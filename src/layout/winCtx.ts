/**
 * Прогресс окна сессий (0 — закрыто, 1 — открыто) для тех, кто живёт внутри
 * окна чата. Нужен только для сдвига колонки текста: окно не меняет ширину,
 * поэтому текст просто едет, а не пересобирается.
 */
import { createContext, useContext } from "react";
import type { SharedValue } from "react-native-reanimated";

const WinCtx = createContext<SharedValue<number> | null>(null);

export const WinProvider = WinCtx.Provider;

export function useWinProgress(): SharedValue<number> | null {
  return useContext(WinCtx);
}
