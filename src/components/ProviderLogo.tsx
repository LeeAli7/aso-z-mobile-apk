/**
 * Логотип провайдера: настоящий знак бренда, а не первая буква.
 *
 * Данные — в core/providerLogos.ts (SVG-пути из simple-icons и
 * @lobehub/icons-static-svg). Если для провайдера знака нет, честно
 * показываем звено цепи, а не выдуманную букву.
 */
import React from "react";
import Svg, { Path } from "react-native-svg";
import { PROVIDER_LOGOS } from "../core/providerLogos";
import { AppIcon } from "../design-system/components/AppIcon";


/** Фирменные цвета: на тёмном фоне знаки без цвета читались как одна серая масса.
 *  Берём только те, где цвет однозначный (simple-icons/lobehub); у остальных
 *  знак остаётся нейтральным, чтобы не выдумывать бренд. */
const BRAND: Record<string, string> = {
  anthropic: "#D97757",
  google: "#4285F4",
  openrouter: "#6566F1",
  groq: "#F55036",
  deepseek: "#4D6BFE",
  mistral: "#FA520F",
  together: "#0F6FFF",
  qwen: "#615CED",
  zhipu: "#3859FF",
  nvidia: "#76B900",
  perplexity: "#20808D",
  cohere: "#39594D",
};

export function ProviderLogo({
  id,
  size = 20,
  color,
}: {
  id: string;
  size?: number;
  color: string;
}) {
  const data = PROVIDER_LOGOS[id];
  const brand = BRAND[id] ?? color;
  if (!data) return <AppIcon name="link" size={size} color={color} />;
  return (
    <Svg width={size} height={size} viewBox={data.vb}>
      {data.paths.map((p, i) => (
        <Path
          key={i}
          d={p.d}
          fill={p.fill ?? brand}
          fillRule={p.rule as any}
          clipRule={p.clip as any}
        />
      ))}
    </Svg>
  );
}
