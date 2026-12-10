/**
 * providerCatalog.ts — готовый список провайдеров, как в OpenCode.
 *
 * Зачем: вручную вбивать endpoint, угадывать путь до /chat/completions и
 * вспоминать, где брать ключ — это ад. Здесь на каждого крупного провайдера
 * лежит пресет: адрес, страница с ключом, env-имя и пара моделей на старт.
 *
 * Что важно:
 *  • baseUrl — ПОЛНЫЙ адрес чата (сколько раз люди вставляли корень и получали
 *    404 на /chat/completions);
 *  • local: true — запускается на самом телефоне/в локальной сети, ключ не нужен;
 *  • models — заготовки, чтобы после подключения сразу было что выбрать.
 *
 * «Свой endpoint» остаётся в конце списка — для всего, чего здесь нет.
 */

export interface CatalogProvider {
  id: string;
  name: string;
  /** Полный адрес чата. Пусто — заполняет пользователь. */
  baseUrl: string;
  /** Где взять ключ. */
  keyUrl?: string;
  /** Как называется переменная в документации — подсказка, не используется в коде. */
  env?: string;
  /** Работает на устройстве/в локальной сети: ключ не нужен. */
  local?: boolean;
  /** Короткая подсказка под именем. */
  hint?: string;
  /** Модели на старт (показываем в списке выбора). */
  models?: string[];
}

export const PROVIDER_CATALOG: CatalogProvider[] = [
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1/chat/completions",
    keyUrl: "https://platform.openai.com/api-keys",
    env: "OPENAI_API_KEY",
    models: ["gpt-5", "gpt-5-mini", "gpt-4.1", "gpt-4o"],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1/messages",
    keyUrl: "https://console.anthropic.com/settings/keys",
    env: "ANTHROPIC_API_KEY",
    hint: "Claude",
    models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"],
  },
  {
    id: "google",
    name: "Google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    keyUrl: "https://aistudio.google.com/apikey",
    env: "GEMINI_API_KEY",
    hint: "Gemini",
    models: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-3-pro-preview"],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    keyUrl: "https://openrouter.ai/keys",
    env: "OPENROUTER_API_KEY",
    hint: "одним ключом — сотни моделей",
  },
  {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1/chat/completions",
    keyUrl: "https://console.groq.com/keys",
    env: "GROQ_API_KEY",
    hint: "очень быстрый",
    models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.3-70b-versatile"],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1/chat/completions",
    keyUrl: "https://platform.deepseek.com/api_keys",
    env: "DEEPSEEK_API_KEY",
    models: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    id: "mistral",
    name: "Mistral",
    baseUrl: "https://api.mistral.ai/v1/chat/completions",
    keyUrl: "https://console.mistral.ai/api-keys",
    env: "MISTRAL_API_KEY",
    models: ["mistral-large-latest", "mistral-small-latest", "codestral-latest"],
  },
  {
    id: "xai",
    name: "xAI",
    baseUrl: "https://api.x.ai/v1/chat/completions",
    keyUrl: "https://console.x.ai",
    env: "XAI_API_KEY",
    hint: "Grok",
    models: ["grok-4", "grok-3-mini"],
  },
  {
    id: "together",
    name: "Together",
    baseUrl: "https://api.together.xyz/v1/chat/completions",
    keyUrl: "https://api.together.ai/settings/api-keys",
    env: "TOGETHER_API_KEY",
    models: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-72B-Instruct-Turbo"],
  },
  {
    id: "fireworks",
    name: "Fireworks",
    baseUrl: "https://api.fireworks.ai/inference/v1/chat/completions",
    keyUrl: "https://fireworks.ai/account/api-keys",
    env: "FIREWORKS_API_KEY",
    models: ["accounts/fireworks/models/deepseek-v3", "accounts/fireworks/models/llama-v3p3-70b-instruct"],
  },
  {
    id: "cerebras",
    name: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1/chat/completions",
    keyUrl: "https://cloud.cerebras.ai",
    env: "CEREBRAS_API_KEY",
    models: ["llama-3.3-70b", "qwen-3-32b"],
  },
  {
    id: "deepinfra",
    name: "DeepInfra",
    baseUrl: "https://api.deepinfra.com/v1/openai/chat/completions",
    keyUrl: "https://deepinfra.com/dash/api_keys",
    env: "DEEPINFRA_API_KEY",
    models: ["deepseek-ai/DeepSeek-V3", "meta-llama/Llama-3.3-70B-Instruct"],
  },
  {
    id: "moonshot",
    name: "Moonshot",
    baseUrl: "https://api.moonshot.ai/v1/chat/completions",
    keyUrl: "https://platform.moonshot.ai/console/api-keys",
    env: "MOONSHOT_API_KEY",
    hint: "Kimi",
    models: ["kimi-k2-0905-preview", "kimi-k2-turbo-preview"],
  },
  {
    id: "qwen",
    name: "Qwen (DashScope)",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
    keyUrl: "https://bailian.console.alibabacloud.com",
    env: "DASHSCOPE_API_KEY",
    models: ["qwen3-coder-plus", "qwen-max", "qwen-plus"],
  },
  {
    id: "zhipu",
    name: "Zhipu",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    keyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
    env: "ZHIPU_API_KEY",
    hint: "GLM",
    models: ["glm-4.6", "glm-4.5-air"],
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1/chat/completions",
    keyUrl: "https://build.nvidia.com",
    env: "NVIDIA_API_KEY",
    models: ["deepseek-ai/deepseek-v3.1", "qwen/qwen3-coder-480b-a35b-instruct"],
  },
  {
    id: "sambanova",
    name: "SambaNova",
    baseUrl: "https://api.sambanova.ai/v1/chat/completions",
    keyUrl: "https://cloud.sambanova.ai/apis",
    env: "SAMBANOVA_API_KEY",
    models: ["DeepSeek-V3.1", "Llama-4-Maverick-17B-128E-Instruct"],
  },
  {
    id: "hyperbolic",
    name: "Hyperbolic",
    baseUrl: "https://api.hyperbolic.xyz/v1/chat/completions",
    keyUrl: "https://app.hyperbolic.xyz/settings",
    env: "HYPERBOLIC_API_KEY",
    models: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-72B-Instruct"],
  },
  {
    id: "perplexity",
    name: "Perplexity",
    baseUrl: "https://api.perplexity.ai/chat/completions",
    keyUrl: "https://www.perplexity.ai/settings/api",
    env: "PERPLEXITY_API_KEY",
    hint: "с поиском в вебе",
    models: ["sonar-pro", "sonar"],
  },
  {
    id: "novita",
    name: "Novita",
    baseUrl: "https://api.novita.ai/v3/openai/chat/completions",
    keyUrl: "https://novita.ai/settings/key-management",
    env: "NOVITA_API_KEY",
    models: ["deepseek/deepseek-v3.1", "qwen/qwen3-235b-a22b-instruct"],
  },
  {
    id: "cohere",
    name: "Cohere",
    baseUrl: "https://api.cohere.ai/compatibility/v1/chat/completions",
    keyUrl: "https://dashboard.cohere.com/api-keys",
    env: "COHERE_API_KEY",
    models: ["command-a-03-2025", "command-r-plus"],
  },
  {
    id: "ollama",
    name: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1/chat/completions",
    local: true,
    hint: "на этом устройстве, ключ не нужен",
    models: ["llama3.2", "qwen2.5-coder", "gemma3"],
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1/chat/completions",
    local: true,
    hint: "локальный сервер, ключ не нужен",
  },
  {
    id: "vllm",
    name: "vLLM",
    baseUrl: "http://127.0.0.1:8000/v1/chat/completions",
    local: true,
    hint: "свой сервер, ключ по желанию",
  },
];

/** Поиск по каталогу: имя, id, подсказка. */
export function findCatalog(q: string): CatalogProvider[] {
  const s = q.trim().toLowerCase();
  if (!s) return PROVIDER_CATALOG;
  return PROVIDER_CATALOG.filter((p) =>
    `${p.name} ${p.id} ${p.hint ?? ""} ${p.env ?? ""}`.toLowerCase().includes(s),
  );
}

export function catalogById(id: string): CatalogProvider | undefined {
  return PROVIDER_CATALOG.find((p) => p.id === id);
}

/**
 * Список моделей у провайдера: GET <корень>/models.
 * Корень получаем из адреса чата — чат всегда заканчивается на /chat/completions
 * или /messages, а список живёт рядом.
 */
export function modelsUrlFor(baseUrl: string): string {
  const u = baseUrl.trim().replace(/\/+$/, "");
  const cut = u
    .replace(/\/chat\/completions$/i, "")
    .replace(/\/messages$/i, "")
    .replace(/\/completions$/i, "");
  return `${cut}/models`;
}

export interface FetchedModel {
  id: string;
  /** Человеческое имя, если провайдер отдал. */
  label?: string;
}

/** Забрать модели. Бросает с понятным текстом — его показываем в форме. */
export async function fetchProviderModels(baseUrl: string, apiKey?: string, signal?: AbortSignal): Promise<FetchedModel[]> {
  const url = modelsUrlFor(baseUrl);
  const resp = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    signal,
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${text.slice(0, 140)}`);
  }
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("ответ не JSON — это точно OpenAI-совместимый адрес?");
  }
  const arr =
    (Array.isArray(json?.data) && json.data) ||
    (Array.isArray(json?.models) && json.models) ||
    (Array.isArray(json) && json) ||
    [];
  const out: FetchedModel[] = [];
  for (const m of arr) {
    const id = typeof m === "string" ? m : m?.id ?? m?.name ?? "";
    if (!id) continue;
    out.push({ id: String(id), label: typeof m === "object" ? m?.display_name ?? m?.name : undefined });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
