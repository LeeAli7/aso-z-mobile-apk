/**
 * Конфиг Expo. Обычная сборка — как в app.json, dev-client — отдельный
 * вариант (APP_VARIANT=dev): свой пакет и dev-иконка с буквой «d», чтобы
 * стоять на телефоне РЯДОМ с боевым Aso и не затирать его данные.
 */
const base = require("./app.json").expo;

const variant = process.env.APP_VARIANT ?? "production";
const dev = variant === "dev";
const adaptiveIcon = dev
  ? {
      ...(base.android?.adaptiveIcon ?? {}),
      foregroundImage: "./assets/adaptive-icon-dev.png",
      monochromeImage: "./assets/android-icon-monochrome-dev.png",
    }
  : (base.android?.adaptiveIcon ?? {});

module.exports = {
  ...base,
  name: base.name,
  icon: dev ? "./assets/icon-dev.png" : base.icon,
  scheme: dev ? "asozdev" : (base.scheme ?? "asoz"),
  ios: {
    ...(base.ios ?? {}),
    bundleIdentifier: dev ? "app.aso.zmobile.dev" : (base.ios?.bundleIdentifier ?? "app.aso.zmobile"),
  },
  android: {
    ...(base.android ?? {}),
    adaptiveIcon,
    package: dev ? "app.aso.zmobile.dev" : base.android.package,
    versionCode: base.android?.versionCode ?? 1,
  },
  extra: {
    ...(base.extra ?? {}),
    variant,
  },
};
