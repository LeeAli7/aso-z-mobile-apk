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
import { speakableText } from "./speechText";

export { speakableText };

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

/** Озвучить текст. Озвучка всегда по явному действию: меню/кнопка/тест. */
export async function speakText(text: string, opts?: { cfg?: VoiceConfig }): Promise<boolean> {
  if (!ttsAvailable()) return false;
  const cfg = opts?.cfg ?? (await loadVoiceConfig());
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

/** Вывести полный список голосов устройства в лог (для диагностики). */
export async function logAvailableVoices(): Promise<void> {
  if (!ttsAvailable() || typeof Speech.getAvailableVoicesAsync !== "function") {
    console.log("[tts] getAvailableVoicesAsync: модуль недоступен");
    return;
  }
  try {
    const all = await Speech.getAvailableVoicesAsync();
    console.log("[tts] getAvailableVoicesAsync:", JSON.stringify(all ?? []));
  } catch (e) {
    console.log("[tts] getAvailableVoicesAsync error:", String(e));
  }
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
