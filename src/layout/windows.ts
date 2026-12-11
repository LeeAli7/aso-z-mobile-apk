/**
 * Геометрия окон. Единственный источник правды и для оболочки (где стоят окна),
 * и для чата (какой ширины в нём текст). Раньше ширину считали в двух местах,
 * и кнопка модели прыгала при каждом изменении.
 *
 * Правило: ширина окна чата НЕ зависит от того, открыто ли окно сессий.
 * Поэтому при выезде сессий текст, пузыри и кнопка модели остаются на месте —
 * едет только само окно.
 */
export type WindowsLayout = {
  tablet: boolean;
  railW: number;
  sessionsW: number;
  chatW: number;
  gap: number;
  /** левый край окна чата в закрытом состоянии (отсчёт от конца рельсы) */
  baseLeft: number;
  /** насколько окно чата уезжает вправо в открытом состоянии */
  travel: number;
  /** ширина колонки текста внутри окна */
  columnW: number;
};

export function computeWindows(W: number): WindowsLayout {
  const tablet = W >= 720;
  const railW = 76;
  const gap = 12;
  const avail = W - railW;

  if (tablet) {
    const sessionsW = Math.min(340, Math.round(avail * 0.3));
    // 48 = 24 слева (после сессий) + 24 справа; столько остаётся в открытом виде
    const chatW = Math.max(520, Math.min(900, avail - sessionsW - gap - 48));
    const baseLeft = Math.round((avail - chatW) / 2);
    const openLeft = sessionsW + gap + 24;
    return {
      tablet,
      railW,
      sessionsW,
      chatW,
      gap,
      baseLeft,
      travel: Math.max(0, openLeft - baseLeft),
      columnW: Math.min(760, chatW - 48),
    };
  }

  // телефон: окно сессий — выдвижной ящик, окно чата уезжает за ним
  const sessionsW = Math.min(320, Math.round(W * 0.78));
  const chatW = avail - 16;
  return {
    tablet,
    railW,
    sessionsW,
    chatW,
    gap,
    baseLeft: 8,
    travel: sessionsW + gap,
    columnW: chatW - 28,
  };
}
