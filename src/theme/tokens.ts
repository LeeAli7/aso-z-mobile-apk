/**
 * Тема-токены «КРОВЬ».
 *
 * Система: чёрный фон, карточки #141416, «снег» — белый текст,
 * «кровь» #FF3B30 — единственный цветной акцент и только по делу:
 * ошибка, подтверждение, разрушительное действие.
 * Главное действие — белая капсула с чёрным текстом, не цветная кнопка.
 */
/** Тема одна — «КРОВЬ» (dark). Светлая вернётся позже отдельным набором. */
export type ThemeName = "dark";

export interface Theme {
  name: ThemeName;
  bg: string;
  surface: string;
  surface2: string;
  border: string;
  text: string;
  dim: string;
  mute: string;
  /** Главное действие: в КРОВИ это белая капсула. */
  accent: string;
  accentHi: string;
  accentDim: string;
  /** Цвет текста НА accent-фоне (кнопки primary) */
  onAccent: string;
  /** Цвет ripple-эффекта (полупрозрачный) */
  ripple: string;
  userBubble: string;
  userText: string;
  codeBg: string;
  codeText: string;
  scrim: string;
  /** Кровь: ошибки и разрушительные действия. */
  danger: string;
  ok: string;
  warn: string;
  purple: string;
}

export const fonts = {
  /** Основной текст интерфейса. */
  sansMedium: "MiSansLatin-Medium",
  sansDemi: "MiSansLatin-Demibold",
  /** Моноширинный — ID, команды, терминал. */
  mono: "GeistMono",
  monoItalic: "GeistMono-Italic",
  /** Пиксельный, для ретро-заголовков. */
  pixel: "PixelifySans",
} as const;

export const themes: Record<"dark", Theme> = {
  // «КРОВЬ» — основной вид приложения.
  dark: {
    name: "dark",
    bg: "#000000",
    surface: "#141416",
    surface2: "#1c1c1f",
    // рамка непрозрачная: полупрозрачные линии в «КРОВИ» запрещены
    border: "#1f1f22",
    text: "#ffffff",
    dim: "#8e8e93",
    mute: "#636366",
    accent: "#ffffff",
    accentHi: "#ededf0",
    accentDim: "#1a1a1c",
    onAccent: "#000000",
    ripple: "rgba(255,255,255,.10)",
    userBubble: "#1f1f22",
    userText: "#ffffff",
    codeBg: "#0a0a0b",
    codeText: "#e6e6ea",
    scrim: "rgba(0,0,0,.62)",
    danger: "#FF3B30",
    ok: "#ffffff",
    warn: "#8e8e93",
    purple: "#8e8e93",
  },
};
