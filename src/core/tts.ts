/**
 * tts.ts — озвучка ответов ассистента.
 *
 * Один вход на всё приложение: speakText(). Конфиг (вкл/голос/скорость)
 * лежит в core/voice.ts, ключ aso_voice_config, поэтому «Голос» в
 * настройках и кнопка у сообщения всегда видят одно и то же.
 *
 * expo-speech — нативный модуль: до пересборки dev-клиента его нет,
 * тогда speakText() честно возвращает false, а кнопка показывает тост.
 * Никаких падений из-за отсутствующего модуля.
 */
import { loadVoiceConfig, VoiceConfig } from "./voice";

let Speech: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  Speech = require("expo-speech");
} catch {
  Speech = null;
}

export function ttsAvailable(): boolean {
  try {
    return !!Speech && typeof Speech.speak === "function";
  } catch {
    return false;
  }
}

/** Markdown → плоский текст для рта: без решёток, звёздочек, ссылок и кода. */
export function speakableText(raw: string): string {
  let s = String(raw || "");
  s = s.replace(/```[\s\S]*?```/g, " … код пропущен … ");
  s = s.replace(/`([^`]+)`/g, "$1");
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  s = s.replace(/^#{1,6}\s*/gm, "");
  s = s.replace(/^\s*[-*+]\s+/gm, "");
  s = s.replace(/^\s*\d+\.\s+/gm, "");
  s = s.replace(/^\s*>\s?/gm, "");
  s = s.replace(/(\*\*|__)(.*?)\1/g, "$2");
  s = s.replace(/(\*|_)(.*?)\1/g, "$2");
  s = s.replace(/~~(.*?)~~/g, "$1");
  s = s.replace(/https?:\/\/\S+/g, "");
  s = s.replace(/^\s*\|.*\|\s*$/gm, "");
  s = s.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (s.length > 3000) {
    const cut = s.slice(0, 3000);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    s = (end > 1500 ? cut.slice(0, end + 1) : cut) + " …";
  }
  return s;
}

/** Озвучить текст. force=true игнорирует выключатель (кнопка «Проверить»). */
export async function speakText(text: string, opts?: { force?: boolean; cfg?: VoiceConfig }): Promise<boolean> {
  if (!ttsAvailable()) return false;
  const cfg = opts?.cfg ?? (await loadVoiceConfig());
  if (!cfg.ttsEnabled && !opts?.force) return false;
  const body = speakableText(text);
  if (!body) return false;
  try {
    await Speech.stop();
    Speech.speak(body, {
      language: cfg.ttsLang || "ru-RU",
      rate: Math.min(2, Math.max(0.5, cfg.ttsRate || 1)),
      ...(cfg.ttsVoice ? { voice: cfg.ttsVoice } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  try {
    Speech?.stop?.();
  } catch {}
}

export interface TtsVoice {
  id: string;
  name: string;
  language: string;
  quality?: string;
}

/** Голоса устройства. Фильтр по языку: ru / en. */
export async function listTtsVoices(langPrefix = "ru"): Promise<TtsVoice[]> {
  if (!ttsAvailable() || typeof Speech.getAvailableVoicesAsync !== "function") return [];
  try {
    const all: any[] = await Speech.getAvailableVoicesAsync();
    return (all || [])
      .filter((v) => String(v.language || "").toLowerCase().startsWith(langPrefix.toLowerCase()))
      .map((v) => ({ id: v.identifier, name: v.name || v.identifier, language: v.language, quality: v.quality }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}
