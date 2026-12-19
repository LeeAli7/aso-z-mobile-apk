/**
 * Глобальное состояние приложения (Context + useReducer).
 * Хранит: юзера/токен (SecureStore), тему, язык, модели, сессии, сообщения.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import * as SecureStore from "expo-secure-store";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { Theme, ThemeName, themes } from "../theme/tokens";
import { Lang } from "../i18n";
import { ModelInfo, loadModels, ChatMessage } from "../core/gateway";
import { listCustomProviders, providersToModels } from "../core/providers";
import { recoverOnLoad } from "../core/recover";
import {
  clearStaleApprovals,
  closeInterruptedApprovals,
  startApprovalPersistence,
  takeStaleApprovals,
} from "../core/approvalStore";
import { loadApiBase } from "../core/env";

/* ── Types ─────────────────────────────────────────────── */

export interface Msg {
  id: string;
  role: "user" | "assistant";
  content: string;
  streaming?: boolean;
  error?: string;
  /** Отправка не удалась: рядом с сообщением — красная кнопка «Повторить». */
  failed?: boolean;
  /** Сообщение отправлено, ответ ещё не пришёл. Переживает перезапуск: если
   *  приложение убили в фоне, на старте такой ход помечается failed. */
  pending?: boolean;
  /** Ход оборвала смерть процесса (не сеть). Такой ход приложение продолжает
   *  само — человек возвращается и видит ответ, а не «Повторить». */
  interrupted?: boolean;
  /** Поток раздумий (reasoning_content) — как отдельный блок в стиле Kimi. */
  thinking?: string;
  /** Карточка инструмента (терминал/файл/поиск) — как в Kimi. */
  tool?: string;
  /** Имя инструмента и сырые аргументы — из них считается дифф правки файла. */
  toolName?: string;
  toolArgs?: string;
  toolState?: "loading" | "done" | "error";
  /** Вывод/ход команды или действия агента — раскрывается как раздумья. */
  toolOutput?: string;
  /** Вложение пользователя: URI картинки (галерея/камера). */
  image?: string;
  /** Вложение пользователя: файл. */
  file?: { name: string; uri: string };
  /** Мультивложение (несколько файлов/фото за раз). */
  attachments?: { kind: "image" | "camera" | "file"; uri: string; name?: string }[];
}

export interface Session {
  id: string;
  name: string;
  messages: Msg[];
  /** modelName выбранной модели (строка), null = авто */
  modelId: string | null;
  createdAt: number;
  updatedAt: number;
  /** Привязка к vibe-проекту: агент знает контекст проекта, файлы пишутся в него. */
  projectId?: string | null;
  /** Сессия создана автозадачей (крон): живёт в отдельном разделе панели. */
  cron?: boolean;
  /** Какой автозадаче принадлежит крон-сессия — для записи причины отказа. */
  cronJobId?: string;
  /** Закреплена наверху списка (долгое нажатие → «Прикрепить»). */
  pinned?: boolean;
  /** Название дала модель по теме разговора — повторно не генерируем. */
  titleAuto?: boolean;
  /** Пользователь переименовал вручную — автоназвание больше не трогает. */
  titleEdited?: boolean;
  /**
   * Полная tool-история последнего агентского хода (как Hermes messages[]):
   * assistant с tool_calls + tool-результаты. При следующем сообщении
   * передаётся модели БЕЗ пересборки из UI (иначе агент «забывает», какие
   * команды уже выполнял — только основной ответ остаётся в памяти).
   */
  agentHistory?: ChatMessage[];
}

interface State {
  token: string | null;
  profile: {
    username: string | null;
    telegramId: number | null;
    premium: boolean;
    quotaUsed: number;
    quotaLimit: number;
  } | null;
  theme: ThemeName;
  lang: Lang;
  models: ModelInfo[];
  customModels: ModelInfo[];
  sessions: Session[];
  activeSessionId: string | null;
  /** Модель по умолчанию для новых сессий (персистится между запусками). */
  defaultModelId: string | null;
  syncing: boolean;
  syncStatus: string; // idle | pending | done | error
  deviceId: string;
  ready: boolean;
}

type Action =
  | { type: "SET_READY" }
  | { type: "SET_TOKEN"; token: string | null }
  | { type: "SET_PROFILE"; profile: State["profile"] }
  | { type: "SET_LANG"; lang: Lang }
  | { type: "SET_MODELS"; models: ModelInfo[] }
  | { type: "SET_CUSTOM_MODELS"; models: ModelInfo[] }
  | { type: "SET_SYNC"; status: string; syncing?: boolean }
  | { type: "SET_DEVICE"; deviceId: string }
  | { type: "ADD_SESSION"; session: Session; activate?: boolean }
  | { type: "UPDATE_SESSION"; sessionId: string; patch: Partial<Session> }
  | { type: "SET_SESSIONS"; sessions: Session[] }
  | { type: "SET_ACTIVE"; sessionId: string | null }
  | { type: "SET_DEFAULT_MODEL"; modelId: string | null }
  | { type: "ADD_MSG"; sessionId: string; msg: Msg }
  | { type: "UPDATE_MSG"; sessionId: string; msgId: string; patch: Partial<Msg> }
  | { type: "FINISH_SESSION_RUN"; sessionId: string }
  | { type: "DELETE_MSG"; sessionId: string; msgId: string }
  | { type: "DELETE_SESSION"; sessionId: string };

function genId(): string {
  try {
    const c = (globalThis as any).crypto;
    if (c?.randomUUID) return c.randomUUID().replace(/-/g, "").slice(0, 16);
  } catch {}
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function genDeviceId(): string {
  // достаточно уникален для устройства; хранится в SecureStore
  return "dev_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-6);
}

const initialState: State = {
  token: null,
  profile: null,
  theme: "dark",
  lang: "ru",
  models: [],
  customModels: [],
  sessions: [],
  activeSessionId: null,
  defaultModelId: null,
  syncing: false,
  syncStatus: "idle",
  deviceId: "",
  ready: false,
};

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "SET_READY":
      return { ...state, ready: true };
    case "SET_TOKEN":
      return { ...state, token: action.token };
    case "SET_PROFILE":
      return { ...state, profile: action.profile };
    case "SET_LANG":
      return { ...state, lang: action.lang };
    case "SET_MODELS":
      return { ...state, models: action.models };
    case "SET_CUSTOM_MODELS":
      return { ...state, customModels: action.models };
    case "SET_SYNC":
      return { ...state, syncStatus: action.status, syncing: action.syncing ?? state.syncing };
    case "SET_DEVICE":
      return { ...state, deviceId: action.deviceId };
    case "SET_SESSIONS":
      // Импорт кладёт сырой JSON: чиним форму, иначе .messages.length
      // и списки падают на первой же сессии без массива сообщений.
      return {
        ...state,
        sessions: action.sessions
          .filter((s) => s && typeof s === "object")
          .map((s) => ({
            ...s,
            id: s.id || genId(),
            name: s.name || "New chat",
            updatedAt: s.updatedAt || s.createdAt || Date.now(),
            messages: Array.isArray(s.messages) ? s.messages.filter(Boolean) : [],
          })),
      };
    case "ADD_SESSION":
      return {
        ...state,
        sessions: [action.session, ...state.sessions],
        // Крон-сессии создаются в фоне и не должны переключать открытый чат:
        // автозадача уводила пользователя из его переписки посреди набора.
        activeSessionId:
          action.activate === false ? state.activeSessionId : action.session.id,
      };
    case "UPDATE_SESSION":
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.sessionId ? { ...s, ...action.patch, updatedAt: Date.now() } : s,
        ),
      };
    case "SET_ACTIVE":
      return { ...state, activeSessionId: action.sessionId };
    case "SET_DEFAULT_MODEL":
      return { ...state, defaultModelId: action.modelId };
    case "ADD_MSG":
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.sessionId
            ? { ...s, messages: [...s.messages, action.msg], updatedAt: Date.now() }
            : s,
        ),
      };
    case "UPDATE_MSG":
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.sessionId
            ? {
                ...s,
                messages: s.messages.map((m) =>
                  m.id === action.msgId ? { ...m, ...action.patch } : m,
                ),
                updatedAt: Date.now(),
              }
            : s,
        ),
      };
    case "FINISH_SESSION_RUN":
      // Идемпотентный финал хода (нормальный, ошибка или стоп): снимаем
      // «печатает», гасим висящий toolState и pending, убираем пустые пузыри.
      // Сообщение пользователя НЕ помечаем failed — это делает только ошибка.
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.sessionId
            ? {
                ...s,
                messages: s.messages
                  .filter((m) => !(m.role === "assistant" && !m.content && !m.tool && !m.thinking))
                  .map((m) => ({
                    ...m,
                    ...(m.streaming ? { streaming: false } : null),
                    ...(m.toolState === "loading"
                      ? { toolState: "done" as const, toolOutput: m.toolOutput ?? "(остановлено)" }
                      : null),
                    ...(m.pending ? { pending: false } : null),
                  })),
                updatedAt: Date.now(),
              }
            : s,
        ),
      };
    case "DELETE_MSG":
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.sessionId
            ? { ...s, messages: s.messages.filter((m) => m.id !== action.msgId), updatedAt: Date.now() }
            : s,
        ),
      };
    case "DELETE_SESSION": {
      const rest = state.sessions.filter((s) => s.id !== action.sessionId);
      if (state.activeSessionId !== action.sessionId) {
        return { ...state, sessions: rest };
      }
      // Удалили открытый чат — открываем следующий нормальный, а не пустоту:
      // раньше в чате оставался экран «нет сессии», хотя чаты были.
      const next =
        [...rest]
          .filter((s) => !s.cron)
          .sort((a, b) => (a.pinned === b.pinned ? b.updatedAt - a.updatedAt : a.pinned ? -1 : 1))[0] ??
        rest[0] ??
        null;
      return { ...state, sessions: rest, activeSessionId: next?.id ?? null };
    }
    default:
      return state;
  }
}

/* ── Context ───────────────────────────────────────────── */

interface Store {
  state: State;
  theme: Theme;
  dispatch: React.Dispatch<Action>;
  t: (
    key: Parameters<typeof import("../i18n").t>[1],
    params?: Record<string, string | number>,
  ) => string;
  newSession: () => string;
  /**
   * «Новый чат» с защитой от пустых: если активная сессия ещё пустая,
   * возвращается она же, иначе создаётся новая. Иначе каждое нажатие
   * плодило новую пустую сессию.
   */
  newChatIfIdle: () => string;
  setActive: (id: string) => void;
  deleteSession: (id: string) => void;
  setDefaultModel: (modelId: string | null) => void;
  saveState: () => void;
}

const Ctx = createContext<Store | null>(null);

const KEYS = {
  token: "aso_token",
  theme: "aso_theme",
  lang: "aso_lang",
  device: "aso_device",
  sessions: "aso_sessions",
  active: "aso_active",
  defaultModel: "aso_default_model",
};

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;

  // «КРОВЬ» — одна тема: чёрный фон, белый текст, красный точечно.
  // Раньше 'system' следовал за системой телефона: при светлой теме весь
  // интерфейс становился белым и кнопки шапки сливались с фоном.
  const theme = themes.dark;

  // ── bootstrap ──
  useEffect(() => {
    (async () => {
      try {
        await loadApiBase();
        // Каждый источник тянем отдельно с catch: на web SecureStore — пустой
        // объект и getItemAsync бросает. Если это роняет Promise.all, сессии
        // не загружаются и persist перетирает их пустым массивом.
        const secureGet = async (k: string) => {
          try { return await SecureStore.getItemAsync(k); } catch { return null; }
        };
        const [tok, th, lg, dev, sessRaw, activeRaw, defModelRaw] = await Promise.all([
          secureGet(KEYS.token),
          AsyncStorage.getItem(KEYS.theme),
          AsyncStorage.getItem(KEYS.lang),
          secureGet(KEYS.device),
          AsyncStorage.getItem(KEYS.sessions),
          AsyncStorage.getItem(KEYS.active),
          AsyncStorage.getItem(KEYS.defaultModel),
        ]);
        // Тема одна: старые «light»/«system» приводим к dark и переписываем ключ.
        if (th && th !== "dark") AsyncStorage.setItem(KEYS.theme, "dark").catch(() => {});
        if (lg === "ru" || lg === "en") dispatch({ type: "SET_LANG", lang: lg });
        if (defModelRaw) dispatch({ type: "SET_DEFAULT_MODEL", modelId: defModelRaw });
        dispatch({ type: "SET_TOKEN", token: tok });
        dispatch({ type: "SET_DEVICE", deviceId: dev || genDeviceId() });
        // Снимок подтверждений, ждавших на момент смерти процесса: читаем и
        // очищаем ДО запуска зеркалирования, иначе пустая очередь перетрёт его.
        const staleApprovals = await takeStaleApprovals().catch(() => []);
        if (sessRaw) {
          try {
            const sessions = JSON.parse(sessRaw) as Session[];
            if (Array.isArray(sessions)) {
              // старые сохранёнки: без id (ломает keyExtractor) и с застрявшим
              // streaming (блокировал ввод). Приводим к валидному виду.
              for (const s of sessions) {
                if (!Array.isArray(s.messages)) s.messages = [];
                s.messages = s.messages.map((m, i) => ({
                  ...m,
                  id: m.id || `${s.id}-${i}`,
                }));
                // Ход оборвался перезапуском приложения (ОС убила процесс в фоне,
                // Metro перезагрузил JS): снимаем «в полёте» и помечаем ход
                // failed, чтобы в чате появилась кнопка «Повторить». Иначе
                // остаётся обрубок ответа или сообщение без ответа — без
                // ошибки и без кнопки, «задача не идёт, тишина».
                recoverOnLoad(s.messages, s.updatedAt ?? s.createdAt ?? 0);
              }
              // Ход, ждавший подтверждения: закрываем с понятной причиной, не
              // возобновляем сам (инструмент не выполнялся) и пишем отказ крону.
              const recovered = closeInterruptedApprovals(
                sessions as any,
                staleApprovals,
                lg === "en" ? "en" : "ru",
              );
              dispatch({ type: "SET_SESSIONS", sessions });
              const savedActive = activeRaw && sessions.some((s) => s.id === activeRaw)
                ? activeRaw
                : (sessions[0]?.id ?? null);
              dispatch({ type: "SET_ACTIVE", sessionId: savedActive });
              if (recovered.cronResults.length) {
                const { setJobResult } = await import("../core/cron");
                for (const r of recovered.cronResults) {
                  await setJobResult(r.jobId, r.result).catch(() => {});
                }
              }
              if (recovered.changed) {
                await AsyncStorage.setItem(KEYS.sessions, JSON.stringify(sessions.slice(0, 200))).catch(() => {});
              }
            }
          } catch {}
        }
        // Снимок снимаем только после сохранения восстановленных сессий;
        // при падении между чтением и записью восстановление повторится.
        await clearStaleApprovals();
      } catch {}
      dispatch({ type: "SET_MODELS", models: loadModels() });
      // Точечно чиним устаревшую запись памяти про Download/aso (остальное не трогаем).
      try {
        const { migrateLegacyMemory } = await import("../core/memory");
        await migrateLegacyMemory();
      } catch {}
      // Старое разрешение «Запретить» (deny) → «Спрашивать» (ask).
      try {
        const { migrateLegacyPermissions } = await import("../core/agentConfig");
        await migrateLegacyPermissions();
      } catch {}
      // кастомные провайдеры пользователя (SecureStore)
      const customs = await listCustomProviders().catch(() => []);
      dispatch({ type: "SET_CUSTOM_MODELS", models: providersToModels(customs) });
      // Только теперь можно зеркалировать живую очередь: снимок прошлого
      // запуска уже прочитан/закрыт, его не перетираем пустым массивом.
      try {
        startApprovalPersistence();
      } catch {}
      dispatch({ type: "SET_READY" });
    })();

    // Встроенный Linux-рантайм (Termux bootstrap) — установка при первом запуске.
    // Не блокируем загрузку UI; результат нигде не ждём — команды [CMD:] сами
    // проверят готовность и покажут понятную ошибку, если рантайм ещё не готов.
    (async () => {
      try {
        const { ensureRuntime } = await import("../core/runtime");
        await ensureRuntime();
        // куратор навыков (P1.3): архивация старых — раз в сутки, не блокируя UI
        const { runCurator } = await import("../core/selfImprove");
        try {
          const last = await AsyncStorage.getItem("aso_curator_last");
          if (!last || Date.now() - parseInt(last, 10) > 86_400_000) {
            await runCurator();
            await AsyncStorage.setItem("aso_curator_last", String(Date.now())).catch(() => {});
          }
        } catch {}
      } catch {}
    })();
  }, []);

  // ── persist ──
  // История чата сохраняется при ЛЮБОМ изменении сессий (не только new/delete),
  // с debounce 400 мс — чтобы не писать AsyncStorage на каждый токен стрима.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!state.ready) return;
    // Пишем ВСЕГДА, даже во время стрима: раз в 1.2 с с дебаунсом это дёшево,
    // а прежний ранний выход означал, что при подвисшем флаге streaming
    // переписка вообще не сохранялась и пропадала после перезагрузки.
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      try {
        // держим до 200 сессий, новые идут в начале массива → обрезаем хвост
        // streaming-флаги в сохранёнку НЕ пишем: после перезапуска сообщение
        // навсегда оставалось «печатает» и блокировало ввод в сессии.
        const clean = state.sessions.slice(0, 200).map((s) =>
          s.messages.some((m) => m.streaming)
            ? { ...s, messages: s.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)) }
            : s,
        );
        AsyncStorage.setItem(KEYS.sessions, JSON.stringify(clean)).catch(() => {});
        AsyncStorage.setItem(KEYS.active, state.activeSessionId ?? "").catch(() => {});
      } catch {}
    }, 1200);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [state.sessions, state.activeSessionId, state.ready]);

  const saveState = useCallback(() => {
    const s = stateRef.current;
    try {
      const clean = s.sessions.slice(0, 200).map((x) =>
        x.messages.some((m) => m.streaming)
          ? { ...x, messages: x.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)) }
          : x,
      );
      AsyncStorage.setItem(KEYS.sessions, JSON.stringify(clean)).catch(() => {});
    } catch {}
  }, []);

  useEffect(() => {
    // Писать сохранёнку можно только ПОСЛЕ чтения сохранёнки. Иначе дефолт
    // (dark/ru) успевает перетереть localStorage раньше, чем bootstrap его
    // прочитает — и выбранная светлая тема откатывалась при каждом запуске.
    if (!state.ready) return;
    try {
      AsyncStorage.setItem(KEYS.theme, state.theme).catch(() => {});
      AsyncStorage.setItem(KEYS.lang, state.lang).catch(() => {});
      if (state.defaultModelId) {
        AsyncStorage.setItem(KEYS.defaultModel, state.defaultModelId).catch(() => {});
      }
    } catch {}
  }, [state.theme, state.lang, state.defaultModelId, state.ready]);

  useEffect(() => {
    const s = stateRef.current;
    if (s.token) SecureStore.setItemAsync(KEYS.token, s.token).catch(() => {});
    else SecureStore.deleteItemAsync(KEYS.token).catch(() => {});
    if (s.deviceId) SecureStore.setItemAsync(KEYS.device, s.deviceId).catch(() => {});
  }, [state.token, state.deviceId]);

  const t = useCallback(
    (key: Parameters<typeof import("../i18n").t>[1], params?: Record<string, string | number>) => {
      const { t: tr } = require("../i18n");
      return tr(stateRef.current.lang, key, params);
    },
    [],
  );

  const newSession = useCallback((): string => {
    const s: Session = {
      id: genId(),
      name: "New chat",
      messages: [],
      modelId: stateRef.current.defaultModelId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    dispatch({ type: "ADD_SESSION", session: s });
    setTimeout(saveState, 0);
    return s.id;
  }, [saveState]);

  // Повторное «Новый чат» не плодит пустые сессии: если пустая (без единого
  // сообщения, не крон и не переименованная) уже есть — переключаемся на неё.
  // Сначала смотрим на активную, потом на самую свежую пустую в списке:
  // «новая сессия уже открыта» — это и та, что в списке, а не только текущая.
  const newChatIfIdle = useCallback((): string => {
    const st = stateRef.current;
    // messages может не быть вовсе: импорт сессий кладёт в стор сырой JSON.
    // Без ?. первая же кнопка «Новый чат» роняла приложение.
    const idle = (x: Session) =>
      !x.cron &&
      !x.titleEdited &&
      !x.projectId &&
      !x.pinned &&
      (x.messages?.length ?? 0) === 0;
    const cur = st.sessions.find((x) => x.id === st.activeSessionId);
    if (cur && idle(cur)) return cur.id;
    const spare = [...st.sessions].filter(idle).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (spare) {
      // Подняли найденную пустую наверх списка — иначе она висела бы внизу.
      dispatch({ type: "UPDATE_SESSION", sessionId: spare.id, patch: { updatedAt: Date.now() } });
      return spare.id;
    }
    return newSession();
  }, [dispatch, newSession]);

  const setDefaultModel = useCallback(
    (modelId: string | null) => dispatch({ type: "SET_DEFAULT_MODEL", modelId }),
    [],
  );

  const setActive = useCallback((id: string) => dispatch({ type: "SET_ACTIVE", sessionId: id }), []);
  const deleteSession = useCallback((id: string) => {
    dispatch({ type: "DELETE_SESSION", sessionId: id });
    setTimeout(saveState, 0);
  }, [saveState]);

  const store: Store = {
    state,
    theme,
    dispatch,
    t,
    newSession,
    newChatIfIdle,
    setActive,
    deleteSession,
    setDefaultModel,
    saveState,
  };

  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

export function useApp(): Store {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}

export { genId, genDeviceId };
