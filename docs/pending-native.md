# Накоплено к одной сборке APK

Сборка — только по явной команде Али. Здесь копится всё, что нельзя проверить
без нового APK. Перед сборкой пройти список и отметить сделанное.

## Нативное (без APK не работает)

- [ ] **Уведомления: markdown → Spannable** — `AsoRuntimeModule.kt`, `mdRich()`.
      `**жирный**` рисуется жирным, обратные кавычки / `#` / `>` / списки срезаются,
      тело до 220 символов. Коммит `d990c66`. Проверить: свернуть приложение,
      дождаться конца хода, посмотреть шторку.
- [ ] **Foreground-служба + wakelock + START_STICKY** — `AsoRuntimeService.kt`,
      `AsoRuntimeModule.kt` (`serviceState.wakelock`, `lastStartError`).
      В APK `1f016d7` есть, на телефоне не проверено. Проверить: свернуть на
      10+ минут, вернуться — ход должен идти, в логе `wakelock: true`.
- [ ] **`AppState`-диагностика** — `ChatScreen.tsx` (JS, но проверяется вместе).

## JS (подхватывается Metro, APK не нужен)

- Компрессия в сводку: `src/core/compaction.ts`, `gateway.ts` (`maybeCompact`).
- Паспорт модели из `/models`: `src/core/modelMeta.ts` — окно, потолок ответа,
  поддержка рассуждения; Google `/v1beta/models`, Anthropic по семейству.
- Рассуждение: DeepSeek `thinking.type`, Gemini `thinkingBudget`/`thinkingLevel`,
  Anthropic `thinking.budget_tokens`.
- Шкала контекста до 1M, верх = максимум провайдера (`modelPrefs.ctxStepsFor`).
- Плашка «История сжата в сводку» + окно со сводкой (`ChatScreen.tsx`).

## Что проверить после сборки

1. Уведомление: жирный заголовок, без `**`, `#`, `` ` ``.
2. Свернуть на 15 минут → вернуться: ход жив, `[fgs] wakelock`.
3. Модель с 1M: окно модели показывает 1M, ползунок доходит до 1M.
4. DeepSeek при «Выкл»: в ответе нет `reasoning_content`.
5. Лог `паспорт <модель>: окно …` при открытии окна модели.

## Системные полосы (панель навигации)
Под боковой панелью снизу виден чёрный пояс системной панели навигации — это не наш вид.
Нужно при сборке: edge-to-edge для навигационной панели (прозрачная, без фона) —
`expo-navigation-bar` (`setBackgroundColorAsync("transparent")`, `setButtonStyleAsync("light")`)
или `androidNavigationBar: { backgroundColor: "#00000000" }` в app.json.
Правка требует новой сборки APK.
