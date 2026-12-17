import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Параметры модели, которые видит пользователь в окне выбора.
 *
 * Хранятся по имени модели: у каждой свой уровень рассуждения, своё окно
 * контекста и свой потолок ответа. Это РАЗНЫЕ величины: окно — сколько всего
 * влезает в запрос (промпт + история + ответ), потолок ответа — сколько
 * токенов модель имеет право написать. Раньше одно поле `ctx` работало и тем
 * и другим, из-за чего на 1M-модели в запрос уходило max_tokens = 1048576.
 */
export type ModelPrefs = {
  /** 0 — выкл, 1 — низкое, 2 — среднее, 3 — высокое */
  reasoning: 0 | 1 | 2 | 3;
  /** Окно контекста модели в токенах (не max_tokens ответа). */
  ctxWindow: number;
  /** true — пользователь выбрал сам; автоинициализация такие prefs не трогает. */
  manual: boolean;
};

/** Ключ модели: один и тот же modelName у разных провайдеров — разные prefs. */
export function prefsKey(model: { baseUrl: string; modelName: string }): string {
  return `${model.baseUrl}|${model.modelName}`;
}

const KEY = "aso.modelPrefs.v2";
const LEGACY_KEY = "aso.modelPrefs.v1";

export const CTX_STEPS = [8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576] as const;
export const CTX_LABELS = ["8K", "16K", "32K", "64K", "128K", "256K", "512K", "1M"];
export const REASONING_LABELS = ["Выкл", "Низкое", "Среднее", "Высокое"];
export const REASONING_API = ["", "low", "medium", "high"] as const;

/** Жёсткий предел ответа: больше 32K за один ход не просим. */
export const MAX_OUTPUT_CEILING = 32768;
/** Как в OpenCode: запас окна 1%, поправка на ошибку оценки входа +15%, пол 1024. */
export const WINDOW_HEADROOM = 0.01;
export const INPUT_ESTIMATE_ERROR = 0.15;
export const MIN_OUTPUT_TOKENS = 1024;

export const DEFAULT_PREFS: ModelPrefs = {
  reasoning: 0,
  ctxWindow: 8192,
  manual: false,
};

type PrefsModel = { baseUrl: string; modelName: string };

type All = Record<string, ModelPrefs>;

const positiveInt = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
};

/**
 * Приведение записи любого возраста к актуальной схеме.
 *
 * Старые prefs хранили окно в `ctx` (а в коде это же значение уходило как
 * max_tokens). При миграции `ctx` становится `ctxWindow`. Поле потолка ответа
 * `maxOutputTokens` больше не хранится и удаляется при загрузке: лимит ответа
 * всегда считается в gateway как min(maxOut, 32768, остаток окна после входа).
 */
export function normalizePrefs(raw: unknown): ModelPrefs {
  const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const reasoning = ([0, 1, 2, 3] as const).includes(p.reasoning as 0 | 1 | 2 | 3)
    ? (p.reasoning as 0 | 1 | 2 | 3)
    : 0;
  const legacyCtx = positiveInt(p.ctx);
  const window = positiveInt(p.ctxWindow) ?? legacyCtx ?? DEFAULT_PREFS.ctxWindow;
  return {
    reasoning,
    ctxWindow: Math.max(1, window),
    manual: p.manual === true,
  };
}

// Чтение и запись идут через одну очередь: savePrefs делает read-modify-write
// всего JSON по моделям, и параллельные сохранения могли затереть соседнюю.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function readAll(): Promise<All> {
  const raw = await AsyncStorage.getItem(KEY);
  let parsed: any = {};
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    parsed = {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) parsed = {};
  let changed = false;
  const all: All = {};
  for (const key of Object.keys(parsed)) {
    const norm = normalizePrefs(parsed[key]);
    all[key] = norm;
    if (JSON.stringify(parsed[key]) !== JSON.stringify(norm)) changed = true;
  }
  if (changed) await AsyncStorage.setItem(KEY, JSON.stringify(all));
  return all;
}

async function readLegacy(): Promise<Record<string, unknown>> {
  try {
    const raw = await AsyncStorage.getItem(LEGACY_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Перенос старых prefs по modelName в ключ baseUrl|modelName.
 * Старые записи могли быть и ручными, и автоинициализированными — считаем их
 * ручными (manual:true), чтобы автоинициализация точно не затерла выбор.
 */
async function takeLegacyLocked(model: PrefsModel, all: All): Promise<ModelPrefs | null> {
  const legacy = await readLegacy();
  if (!Object.prototype.hasOwnProperty.call(legacy, model.modelName)) return null;
  const migrated: ModelPrefs = { ...normalizePrefs(legacy[model.modelName]), manual: true };
  const key = prefsKey(model);
  all[key] = migrated;
  await AsyncStorage.setItem(KEY, JSON.stringify(all));
  delete legacy[model.modelName];
  if (Object.keys(legacy).length) await AsyncStorage.setItem(LEGACY_KEY, JSON.stringify(legacy));
  else await AsyncStorage.removeItem(LEGACY_KEY);
  return migrated;
}

export async function loadPrefs(model: PrefsModel): Promise<ModelPrefs> {
  try {
    return await serial(async () => {
      const all = await readAll();
      const key = prefsKey(model);
      if (all[key]) return all[key];
      return (await takeLegacyLocked(model, all)) ?? DEFAULT_PREFS;
    });
  } catch {
    return DEFAULT_PREFS;
  }
}

/** Ручное сохранение (ползунки): выставляет флаг manual. */
export async function savePrefs(model: PrefsModel, prefs: ModelPrefs): Promise<void> {
  try {
    await serial(async () => {
      const all = await readAll();
      const key = prefsKey(model);
      if (!all[key]) await takeLegacyLocked(model, all);
      all[key] = normalizePrefs(prefs);
      await AsyncStorage.setItem(KEY, JSON.stringify(all));
    });
  } catch {}
}

/**
 * Автоинициализация окна по реальному максимуму модели.
 * Не перезаписывает ручной выбор (manual:true); для авто-записи обновляет
 * окно, когда паспорт/снимок/проба уточнили максимум.
 */
export async function ensureAutoPrefs(model: PrefsModel, targetWindow: number): Promise<ModelPrefs> {
  try {
    return await serial(async () => {
      const all = await readAll();
      const key = prefsKey(model);
      let cur: ModelPrefs | undefined = all[key];
      if (!cur) cur = (await takeLegacyLocked(model, all)) ?? undefined;
      if (cur && cur.manual) return cur;
      const target = positiveInt(targetWindow);
      const next = normalizePrefs({
        ...DEFAULT_PREFS,
        ...(cur ?? {}),
        ctxWindow: target ?? cur?.ctxWindow ?? DEFAULT_PREFS.ctxWindow,
        manual: false,
      });
      all[key] = next;
      await AsyncStorage.setItem(KEY, JSON.stringify(all));
      return next;
    });
  } catch {
    return DEFAULT_PREFS;
  }
}

/** Есть ли уже запись prefs для этой модели (любая, ручная или авто)? */
export async function hasPrefs(model: PrefsModel): Promise<boolean> {
  try {
    return await serial(async () => {
      const all = await readAll();
      return !!all[prefsKey(model)];
    });
  } catch {
    return false;
  }
}

/** Ближайший разрешённый шаг контекста (провайдер может не знать 200K). */
export function ctxIndex(ctx: number): number {
  let best = 0;
  for (let i = 0; i < CTX_STEPS.length; i++) if (CTX_STEPS[i] <= ctx) best = i;
  return best;
}

/** «131072» → «131K», «1000000» → «1M». */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 10 ? Math.round(m) : Math.round(m * 10) / 10}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

/**
 * Шаги ползунка под конкретную модель: сверху — то, что провайдер реально
 * отдал в /models, ниже — стандартная лестница. Если провайдер молчит,
 * остаётся лестница до 200K (это осторожное значение, а не потолок модели).
 */
export function ctxStepsFor(max?: number): { steps: number[]; labels: string[] } {
  const known = Number.isFinite(max) && (max as number) > 0;
  const cap = known ? (max as number) : 200000;
  const steps: number[] = CTX_STEPS.filter((s) => s <= cap);
  if (steps.length === 0) steps.push(Math.min(cap, 8192));
  const last = steps[steps.length - 1];
  // реальный максимум провайдера не обязан совпадать со ступенькой
  if (cap > last) steps.push(Math.floor(cap));
  return { steps, labels: steps.map(fmtTokens) };
}

/** Не даём сохранённому окну превысить максимум модели. */
export function clampCtx(ctx: number, max?: number): number {
  if (!Number.isFinite(max) || !max || max <= 0) return ctx;
  return Math.min(ctx, Math.floor(max));
}

/**
 * Безопасный max_tokens для конкретного запроса.
 *
 * Потолок ответа ограничен тремя вещами: желанием пользователя/дефолтом,
 * паспортом модели и свободным местом окна после оценки входа. Никогда не
 * отдаём `max_tokens = окно` — это гарантированное превышение лимита на любом
 * непустом промпте.
 */
export function clampMaxOutput(
  requested: number,
  opts: { windowTokens?: number; modelMaxOut?: number; inputTokens?: number } = {},
): number {
  const req = positiveInt(requested) ?? MAX_OUTPUT_CEILING;
  let cap = Math.min(req, MAX_OUTPUT_CEILING);
  const modelCap = positiveInt(opts.modelMaxOut);
  if (modelCap) cap = Math.min(cap, modelCap);
  const win = positiveInt(opts.windowTokens);
  // Окно неизвестно — остаётся только потолок ответа модели/приложения.
  if (!win) return Math.max(1, cap);
  const input = Math.max(0, Math.floor(opts.inputTokens ?? 0));
  // Как у OpenCode (model-request.ts): 1% окна — запас, ко входа — +15% на
  // ошибку оценки. Это именно лимит ОТВЕТА; окно в max_tokens не подставляем.
  const room = Math.floor(win * (1 - WINDOW_HEADROOM)) - input - Math.ceil(input * INPUT_ESTIMATE_ERROR);
  return Math.max(1, Math.min(cap, Math.max(MIN_OUTPUT_TOKENS, room)));
}
