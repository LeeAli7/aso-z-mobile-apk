import 'react-native-gesture-handler';
import { registerRootComponent } from 'expo';
// Журнал ставим ДО приложения: тогда в него попадают даже падения на старте.
import { trace, traceErr } from './src/core/trace';

import App from './App';

// Любая неперехваченная ошибка — строкой в журнал с местом и стеком.
// Без этого приложение «просто закрылось», и причину приходилось угадывать.
const g: any = (globalThis as any).ErrorUtils;
if (g?.setGlobalHandler) {
  const prev = g.getGlobalHandler?.();
  g.setGlobalHandler((e: any, isFatal?: boolean) => {
    traceErr(`НЕ ПЕРЕХВАЧЕНО${isFatal ? " (фатально)" : ""}`, e);
    if (prev) prev(e, isFatal);
  });
}
// Необработанные промисы: раньше молчали, теперь видно.
const proc: any = (globalThis as any).process;
proc?.on?.('unhandledRejection', (r: any) => {
  traceErr('необработанный промис', r?.reason ?? r);
});

trace('app', 'приложение стартовало');

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
