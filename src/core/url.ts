/**
 * Нормализация chat-completion endpoint.
 *
 * Юзер вводит base URL провайдера как угодно:
 *   https://api.example.com
 *   https://api.example.com/v1
 *   https://api.example.com/v1/
 *   https://api.example.com/v1/chat/completions
 *   https://api.kilo.ai/api/openrouter
 *
 * А мы обязаны POST-ить ровно в /chat/completions — иначе 404.
 * Сюда вынесено, чтобы и gateway, и testProvider, и будущие
 * команды использовали одну логику.
 */

/** Путь, которым заканчиваются chat-completion endpoint'ы (без учёта регистра и слаша). */
const CHAT_PATH = "chat/completions";

/**
 * Приводит base URL к полному chat-completions endpoint.
 * Ничего не бьёт по сети — чистая строка.
 */
export function normalizeChatUrl(base: string): string {
  const clean = (base || "").trim().replace(/\/+$/, "");
  if (!clean) return clean;
  const lower = clean.toLowerCase();

  // Google Generative Language: у него есть OpenAI-совместимый слой
  // (/v1beta/openai), но люди вставляют нативный endpoint вида
  // .../v1beta/models/gemini-2.5-pro:generateContent — на него уходит
  // OpenAI-тело, и Google отвечает 404, а инструменты «не поддерживаются».
  // Приводим любой такой адрес к /v1beta/openai/chat/completions.
  if (lower.includes("generativelanguage.googleapis.com")) {
    const m = clean.match(/^(https?:\/\/generativelanguage\.googleapis\.com\/(?:v1beta|v1))(?:[\/?#].*)?$/i);
    if (m) return m[1] + "/openai/chat/completions";
    if (lower.endsWith("/openai/" + CHAT_PATH)) return clean;
    if (lower.endsWith("/openai")) return clean + "/" + CHAT_PATH;
    return clean + "/" + CHAT_PATH;
  }

  // уже заканчивается на /chat/completions — как есть
  if (lower.endsWith("/" + CHAT_PATH)) return clean;
  return clean + "/" + CHAT_PATH;
}

/**
 * Базовый URL провайдера (для отображения в UI) — без /chat/completions.
 */
export function baseProviderUrl(endpoint: string): string {
  const clean = (endpoint || "").trim().replace(/\/+$/, "");
  const lower = clean.toLowerCase();
  if (lower.endsWith("/" + CHAT_PATH)) {
    return clean.slice(0, -(CHAT_PATH.length + 1));
  }
  return clean;
}

/**
 * Имя модели в теле запроса. Люди копируют его из Google-документации
 * вместе с префиксом и методом: `models/gemini-2.5-pro:generateContent`.
 * В теле должно быть чистое `gemini-2.5-pro`.
 */
/**
 * id модели для тела запроса.
 *
 * У своих провайдеров `modelName` = `p_xxxx:имя`, а настоящее имя — в `apiModel`.
 * Если `apiModel` пустой (старая запись, миграция, ручное редактирование),
 * раньше уходила ПУСТАЯ строка — провайдер отвечал «модель не выбрана», хотя в
 * интерфейсе она выбрана. Теперь имя достаём из `modelName`.
 */
export function resolveModelId(m: { apiModel?: string; modelName?: string } | null | undefined): string {
  const api = String(m?.apiModel ?? "").trim();
  if (api) return apiModelName(api);
  const name = String(m?.modelName ?? "").trim();
  const tagged = name.match(/^(p_[a-z0-9]+|[a-f0-9]{12,32}):(.+)$/i);
  return apiModelName(tagged ? tagged[2] : name);
}

export function apiModelName(name: string): string {
  let s = String(name || "").trim();
  s = s.replace(/^models\//i, "");
  // Срезаем ТОЛЬКО метод Google. Раньше резался любой `:хвост` — и модели
  // вида `vendor/model:free` уезжали провайдеру без `:free`, он отвечал
  // «нет такой модели», хотя модель рабочая.
  s = s.replace(/:(generateContent|streamGenerateContent|countTokens|embedContent)$/i, "");
  return s;
}

/**
 * Ключ кэша префикса для OpenAI-совместимых провайдеров.
 *
 * OpenCode шлёт `prompt_cache_key` всегда, когда провайдер это умеет
 * (packages/core/src/session/model-request.ts:334): ключ одинаковый на всю
 * сессию, поэтому роутер держит повторные запросы на том же шарде, а провайдер
 * отдаёт совпавший префикс из кэша. У DeepSeek/Gemini кэш и так включается по
 * стабильному префиксу, ключ им не нужен; Anthropic требует cache_control.
 *
 * Возвращаем null, если провайдер про поле не знает: лишнее поле в теле — это
 * 400 у строгих шлюзов.
 */
export function cacheKeyFor(endpoint: string, messages: { role?: string; content?: unknown }[]): string | null {
  let host = "";
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return null;
  }
  const ok =
    host === "api.openai.com" ||
    host.endsWith(".openai.azure.com") ||
    host === "openrouter.ai" ||
    host === "ai-gateway.vercel.sh";
  if (!ok) return null;

  // Стабильная основа ключа: системный промпт + первый вопрос. Внутри одной
  // беседы не меняется, между беседами — разный.
  const sys = String(messages.find((m) => m.role === "system")?.content ?? "");
  const first = String(messages.find((m) => m.role === "user")?.content ?? "");
  const seed = `${sys.slice(0, 400)}|${first.slice(0, 400)}`;
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) >>> 0;
  return `aso-${h.toString(36)}`;
}
