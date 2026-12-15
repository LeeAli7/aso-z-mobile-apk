/**
 * Маршруты приложения — один список для панели, рельсы и стека.
 *
 * Глубина ровно два уровня:
 *   • корень — Чаты, Агенты, Коннекторы, Терминал, Хранилище, Настройки;
 *   • второй уровень — экран, открытый из корня (Доска, Использование,
 *     Настройки агента, Провайдеры).
 *
 * Панель всегда подсвечивает КОРЕНЬ открытого экрана: на «Доске» горит
 * «Агенты», в «Провайдерах» — шестерня настроек. Третьего уровня нет:
 * переход из панели в другой корень схлопывает стек до «Чаты + корень»
 * (см. go() в App.tsx).
 */

export type RouteName =
  | "Main"
  | "Agents"
  | "Connectors"
  | "Terminal"
  | "Storage"
  | "Settings"
  | "AgentSettings"
  | "Providers"
  | "Kanban"
  | "Usage";

/** Корневые разделы — ровно те, что видны в панели и рельсе. */
export const ROOT_ROUTES: RouteName[] = [
  "Main",
  "Agents",
  "Connectors",
  "Terminal",
  "Storage",
  "Settings",
];

/** Второй уровень: экран → его корень. */
export const CHILD_PARENT: Partial<Record<RouteName, RouteName>> = {
  AgentSettings: "Agents",
  Kanban: "Agents",
  Usage: "Agents",
  Providers: "Settings",
};

/** Корень, к которому относится экран (для подсветки в панели). */
export function rootOf(route: string): RouteName {
  return (CHILD_PARENT as Record<string, RouteName>)[route] ?? (route as RouteName);
}

export function isRootRoute(route: string): boolean {
  return ROOT_ROUTES.indexOf(route as RouteName) >= 0;
}
