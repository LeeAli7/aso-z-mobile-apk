/**
 * Кто из команд хода действительно провалился.
 *
 * Красный в интерфейсе значит ровно одно: «эта команда не выполнилась».
 * Когда цепочка обрывается, раньше краснели ВСЕ карточки хода — включая те,
 * что уже успешно отработали, и готовая работа выглядела как ошибка.
 * Теперь гасим только те, что ещё висят в работе.
 */
export function toolsToFail(
  messages: { id: string; toolState?: "loading" | "done" | "error" }[],
  ids: string[],
): string[] {
  const byId = new Map(messages.map((m) => [m.id, m]));
  return ids.filter((id) => byId.get(id)?.toolState !== "done");
}
