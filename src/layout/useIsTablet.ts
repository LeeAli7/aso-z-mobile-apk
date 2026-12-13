/**
 * Планшет = окно шириной от 720 px. На планшете экраны живут постоянными
 * окнами рядом с рельсой, поэтому «назад» на уровень стека не нужен:
 * уводит в предыдущую вкладку. Возврат на уровень ВНУТРИ экрана остаётся.
 */
import { useWindowDimensions } from "react-native";

export function useIsTablet() {
  return useWindowDimensions().width >= 720;
}
