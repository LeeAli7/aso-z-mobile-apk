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


/* Знаки — монохромные: фирменные цвета в списке читались как пёстрая
 *  россыпь и спорили с интерфейсом. Цвет приходит только снаружи. */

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
  if (!data) return <AppIcon name="link" size={size} color={color} />;
  return (
    <Svg width={size} height={size} viewBox={data.vb}>
      {data.paths.map((p, i) => (
        <Path
          key={i}
          d={p.d}
          fill={color}
          fillRule={p.rule as any}
          clipRule={p.clip as any}
        />
      ))}
    </Svg>
  );
}
