/**
 * Нативный протокол Gemini (generateContent / streamGenerateContent).
 *
 * Порт из OpenCode v2: `packages/ai/src/protocols/gemini.ts`,
 * `utils/gemini-generate-content.ts`, `utils/gemini-json-schema.ts`.
 *
 * OpenCode НЕ ходит в Google через OpenAI-совместимый слой: он говорит с
 * `https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse`
 * родным телом — `contents` (роли user/model), `systemInstruction`,
 * `tools[].functionDeclarations[].parametersJsonSchema`,
 * `toolConfig.functionCallingConfig`. Именно поэтому у них нет «invalid
 * argument»: OpenAI-слой Google строже и валит то, что нативный принимает.
 *
 * Здесь тот же путь: переводим наш OpenAI-совместимый запрос в родной формат
 * Gemini и разбираем его поток обратно.
 */

import type { Tokens } from "./usageRead";

type Any = any;

/**
 * Родной протокол — ТОЛЬКО когда запрос идёт прямо в Google.
 *
 * По имени модели определять нельзя: за прокси (OpenAI-совместимым) живут те
 * же gemini-модели, и путь `/models/{m}:streamGenerateContent` там просто не
 * существует — провайдер отвечает 404 «нет такой модели». Ровно так модели,
 * которые работали, начали «пропадать».
 */
export function isGemini(baseUrl: string): boolean {
  const u = String(baseUrl || "").toLowerCase();
  return u.includes("generativelanguage.googleapis.com") || u.includes("aiplatform.googleapis.com");
}

/** Базовый адрес v1beta без хвостов `/openai`, `/v1beta/...`. */
export function geminiBase(baseUrl: string): string {
  let u = String(baseUrl || "").trim().replace(/\/+$/, "");
  // Base URL может быть записан как OpenAI-совместимый адрес целиком:
  //   .../v1beta/openai/chat/completions  →  .../v1beta
  // Раньше срезались только хвосты /v1beta/openai, а /chat/completions оставался,
  // и родной путь получался вида
  //   /v1beta/openai/chat/completions/models/gemini-…:streamGenerateContent → 404.
  // Ровно это и убивало Gemini после переключения с Groq.
  u = u.replace(/\/chat\/completions$/i, "").replace(/\/completions$/i, "");
  u = u.replace(/\/openai$/i, "");
  u = u.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "");
  if (/generativelanguage\.googleapis\.com$/i.test(u)) u += "/v1beta";
  return u;
}

export function geminiUrl(baseUrl: string, model: string): string {
  return `${geminiBase(baseUrl)}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
}

export function geminiHeaders(apiKey?: string | null): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
  if (apiKey) h["x-goog-api-key"] = apiKey;
  return h;
}

// ── JSON Schema: то, что Gemini не переваривает в parametersJsonSchema ────────
const MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]);
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function normalizeNode(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(normalizeNode);
  if (!isRec(schema)) return schema;
  const props = isRec(schema.properties) ? schema.properties : undefined;
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      if (key === "$schema") return [];
      if (MAPS.has(key) && isRec(value)) {
        return [[key, Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeNode(v)]))]];
      }
      if (key === "required" && props && Array.isArray(value)) {
        return [[key, value.filter((n) => typeof n === "string" && Object.hasOwn(props, n))]];
      }
      if (key === "exclusiveMinimum" && typeof value === "boolean") {
        return value && typeof schema.minimum === "number" ? [[key, schema.minimum]] : [];
      }
      if (key === "exclusiveMaximum" && typeof value === "boolean") {
        return value && typeof schema.maximum === "number" ? [[key, schema.maximum]] : [];
      }
      if (key === "minimum" && schema.exclusiveMinimum === true) return [];
      if (key === "maximum" && schema.exclusiveMaximum === true) return [];
      if (key === "items" && Array.isArray(value)) return [["prefixItems", value.map(normalizeNode)]];
      if (key === "additionalItems" && Array.isArray(schema.items)) return [["items", normalizeNode(value)]];
      return [[key, normalizeNode(value)]];
    }),
  );
}

/** Схема инструмента в виде, который принимает Gemini. */
export function normalizeSchema(schema: Any): Any {
  const out = normalizeNode(schema ?? { type: "object", properties: {} });
  return isRec(out) ? out : { type: "object", properties: {} };
}

// ── Запрос ───────────────────────────────────────────────────────────────────
function textOf(content: Any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === "string" ? p : p?.type === "text" ? p.text ?? "" : ""))
      .join("");
  }
  return "";
}

function partsOf(content: Any): Any[] {
  if (typeof content === "string") return content.trim() ? [{ text: content }] : [];
  if (!Array.isArray(content)) return [];
  const parts: Any[] = [];
  for (const p of content) {
    if (typeof p === "string") {
      if (p.trim()) parts.push({ text: p });
      continue;
    }
    if (p?.type === "text" && p.text) parts.push({ text: p.text });
    else if (p?.type === "image_url") {
      const url = String(p.image_url?.url ?? "");
      const m = url.match(/^data:([^;]+);base64,(.*)$/);
      if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    }
  }
  return parts;
}

export interface GeminiRequestInput {
  messages: Any[];
  tools: Any[];
  systemPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  toolChoice?: "auto" | "required";
  /** 0 — выкл, 1–3 — низкое/среднее/высокое (thinkingBudget/thinkingLevel). */
  reasoning?: number;
  modelId?: string;
}

export function toGeminiBody(input: GeminiRequestInput): Any {
  const contents: Any[] = [];
  const systemTexts: string[] = [];
  if (input.systemPrompt && String(input.systemPrompt).trim()) systemTexts.push(String(input.systemPrompt));

  // id вызова → имя инструмента: functionResponse требует имя, а не id
  const callNames = new Map<string, string>();
  const push = (role: "user" | "model", parts: Any[]) => {
    if (!parts.length) return;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) prev.parts.push(...parts);
    else contents.push({ role, parts });
  };

  for (const m of input.messages ?? []) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "system") {
      const t = textOf(m.content);
      if (t.trim()) systemTexts.push(t);
      continue;
    }
    if (m.role === "user") {
      push("user", partsOf(m.content));
      continue;
    }
    if (m.role === "assistant") {
      const parts: Any[] = [];
      const t = textOf(m.content);
      if (t.trim()) parts.push({ text: t });
      for (const c of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        const name = c?.function?.name ?? c?.name ?? "";
        let args: Any = {};
        const raw = c?.function?.arguments ?? c?.arguments ?? "{}";
        try {
          args = typeof raw === "string" ? JSON.parse(raw || "{}") : raw;
        } catch {
          args = {};
        }
        if (c?.id) callNames.set(String(c.id), name);
        parts.push({ functionCall: { name, args } });
      }
      push("model", parts);
      continue;
    }
    if (m.role === "tool") {
      const id = String(m.tool_call_id ?? "");
      const name = callNames.get(id) ?? String(m.name ?? "tool");
      const result = textOf(m.content) || "(пусто)";
      push("user", [{ functionResponse: { name, response: { result } } }]);
      continue;
    }
  }

  const body: Any = { contents };
  if (systemTexts.length) body.systemInstruction = { parts: [{ text: systemTexts.join("\n\n") }] };
  if (input.tools?.length) {
    body.tools = [
      {
        functionDeclarations: input.tools.map((t: Any) => {
          const fn = t?.function ?? t;
          return {
            name: String(fn?.name ?? ""),
            description: String(fn?.description ?? ""),
            parametersJsonSchema: normalizeSchema(fn?.parameters),
          };
        }),
      },
    ];
    if (input.toolChoice === "required") {
      body.toolConfig = { functionCallingConfig: { mode: "ANY" } };
    }
  }
  const gen: Any = {};
  if (typeof input.maxTokens === "number") gen.maxOutputTokens = input.maxTokens;
  if (typeof input.temperature === "number") gen.temperature = input.temperature;
  // Рассуждение Gemini: 2.5 — бюджет токенов (0 = выключено), 3.x — уровень.
  if (typeof input.reasoning === "number" && input.reasoning >= 0) {
    const lvl = Math.min(3, Math.max(0, input.reasoning));
    const id = String((input as Any).modelId ?? "").toLowerCase();
    if (/gemini-(3|4)/.test(id)) {
      // у 3.x/4.x размышление не выключается: «Выкл» = самый низкий уровень
      gen.thinkingConfig = { thinkingLevel: lvl <= 1 ? "low" : "high" };
    } else if (id.includes("gemini-2.5")) {
      // у 2.5-pro минимум 128 токенов, ноль он не принимает
      const floor = /pro/.test(id) ? 128 : 0;
      const rawBudget = Math.max(floor, [0, 1024, 4096, 16384][lvl]);
      // Бюджет размышления режем под maxOutputTokens (fitThinkingBudget из
      // OpenCode): больше половины ответа оставляет модель без места на текст.
      const maxOut = input.maxTokens;
      const budget =
        typeof maxOut !== "number" || rawBudget <= maxOut / 2
          ? rawBudget
          : Math.max(512, Math.floor(maxOut / 2));
      gen.thinkingConfig = { thinkingBudget: budget };
    }
  }
  if (Object.keys(gen).length) body.generationConfig = gen;
  return body;
}

// ── Ответ ────────────────────────────────────────────────────────────────────
export interface GeminiCall {
  id: string;
  name: string;
  arguments: string;
}
export interface GeminiResult {
  text: string;
  reasoning: string;
  calls: GeminiCall[];
  usage?: Tokens;
  finishReason: string | null;
  finished: boolean;
}

const FILTERED = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "LANGUAGE",
]);

export async function readGeminiStream(
  resp: Response,
  cb: { onToken?: (t: string) => void; onThinking?: (t: string) => void } = {},
): Promise<GeminiResult> {
  const result: GeminiResult = { text: "", reasoning: "", calls: [], finishReason: null, finished: true };
  if (!resp.body) return result;
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handle = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const raw = trimmed.slice(5).trim();
    if (!raw || raw === "[DONE]") return;
    let ev: Any;
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    const fb = ev?.promptFeedback;
    if (fb?.blockReason) {
      throw new Error(`Gemini заблокировал запрос (${fb.blockReason})${fb.blockReasonMessage ? `: ${fb.blockReasonMessage}` : ""}`);
    }
    const cand = ev?.candidates?.[0];
    if (cand?.finishReason) result.finishReason = String(cand.finishReason);
    for (const part of cand?.content?.parts ?? []) {
      if (part?.functionCall) {
        const fc = part.functionCall;
        result.calls.push({
          id: String(fc.id ?? `call_${result.calls.length}`),
          name: String(fc.name ?? ""),
          arguments: JSON.stringify(fc.args ?? {}),
        });
        continue;
      }
      if (typeof part?.text === "string" && part.text) {
        if (part.thought) {
          result.reasoning += part.text;
          cb.onThinking?.(part.text);
        } else {
          result.text += part.text;
          cb.onToken?.(part.text);
        }
      }
    }
    const u = ev?.usageMetadata;
    if (u) {
      const prompt = Number(u.promptTokenCount ?? 0);
      const completion = Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0);
      result.usage = {
        promptTokens: prompt,
        completionTokens: completion,
        totalTokens: Number(u.totalTokenCount ?? prompt + completion),
        cachedTokens: Number(u.cachedContentTokenCount ?? 0),
        cacheWriteTokens: 0,
      };
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) handle(line);
  }
  if (buffer.trim()) handle(buffer);

  if (result.finishReason && FILTERED.has(result.finishReason) && !result.text) {
    throw new Error(`Gemini остановил ответ (${result.finishReason})`);
  }
  if (result.finishReason === "MAX_TOKENS") result.finished = false;
  return result;
}
