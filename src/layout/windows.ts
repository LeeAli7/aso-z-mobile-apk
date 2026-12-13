/**
 * Геометрия окон. Единственный источник правды и для оболочки, и для чата.
 *
 * Планшет:
 *  • окно чата — рамка почти на весь экран (по 8 px от краёв);
 *  • окно сессий стоит слева сразу за рельсой, окно чата — справа от него с
 *    зазором gap; при закрытии сессий окно чата доезжает до левого края;
 *  • колонка текста постоянной ширины центрируется в видимой части и при
 *    выезде сессий только сдвигается — не пересобирается. Ширина колонки
 *    рассчитана по открытому состоянию, поэтому текст не переверстывается.
 */
export type WindowsLayout = {
  tablet: boolean;
  railW: number;
  sessionsW: number;
  chatW: number;
  gap: number;
  /** отступ окна от краёв */
  pad: number;
  /** левый край окна чата (отсчёт от конца рельсы) */
  baseLeft: number;
  /** насколько окно чата уезжает вправо (только телефон — ящик) */
  travel: number;
  /** ширина колонки текста в окне */
  columnW: number;
};

export function computeWindows(W: number): WindowsLayout {
  const tablet = W >= 720;
  const railW = 76;
  const gap = 8;
  const pad = 8;
  const avail = W - railW;
  const chatW = avail - pad * 2;

  if (tablet) {
    const sessionsW = Math.min(340, Math.round(avail * 0.28));
    // сколько остаётся окну чата в открытом виде (после сессий и зазора)
    const openW = chatW - sessionsW - gap;
    return {
      tablet,
      railW,
      sessionsW,
      chatW,
      gap,
      pad,
      baseLeft: pad,
      travel: 0,
      columnW: Math.max(360, Math.min(760, openW - 48)),
    };
  }

  // телефон: окно сессий — ящик слева, окно чата уезжает за ним
  const sessionsW = Math.min(320, Math.round(W * 0.78));
  return {
    tablet,
    railW,
    sessionsW,
    chatW,
    gap,
    pad,
    baseLeft: pad,
    travel: sessionsW + gap,
    columnW: chatW - 28,
  };
}
