/**
 * voice.ts — голос (Hermes: stt/*, tts/*) + проводка ввода.
 *
 * STT-префы (legacy-фолбэк SettingsScreen) + проводка expo-speech-recognition:
 * пермишены, start/stop, статус. UI подписывается на события модуля напрямую
 * (useSpeechRecognitionEvent), текст дописывается в инпут, НЕ отправляется сам.
 * TTS-движок — core/tts.ts (expo-speech); здесь конфиг и STT-проводка.
 *
 * На web работает через браузерный SpeechRecognition (модуль сам фолбэчится).
 * Без нативного модуля — available=false, UI прячет кнопку.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

export interface VoiceConfig {
  /** Язык распознавания. */
  sttLang: string;
  /** Язык/голос синтеза. */
  ttsLang: string;
  /** Конкретный голос устройства (identifier), пусто — системный по языку. */
  ttsVoice?: string;
  /** Скорость речи 0.5..2.0. */
  ttsRate: number;
}

const KEY = "aso_voice_config";

export const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  sttLang: "ru-RU",
  ttsLang: "ru-RU",
  ttsVoice: "",
  ttsRate: 1.0,
};

export async function loadVoiceConfig(): Promise<VoiceConfig> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const base = { ...DEFAULT_VOICE_CONFIG };
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        Object.assign(base, parsed);
        // Переключателя языка в UI больше нет: старые en-US из aso_voice_config
        // не должны молча оставлять TTS/STT английскими — возвращаем ru-RU.
        const hadOtherLang = !!parsed && (parsed.sttLang !== "ru-RU" || parsed.ttsLang !== "ru-RU");
        base.sttLang = "ru-RU";
        base.ttsLang = "ru-RU";
        if (hadOtherLang) {
          try { await AsyncStorage.setItem(KEY, JSON.stringify(base)); } catch {}
        }
      } catch {}
    }
    return base;
  } catch {
    return { ...DEFAULT_VOICE_CONFIG };
  }
}

export async function saveVoiceConfig(patch: Partial<VoiceConfig>): Promise<VoiceConfig> {
  const cur = await loadVoiceConfig();
  const next: VoiceConfig = { ...cur, ...patch };
  if (next.ttsRate < 0.5) next.ttsRate = 0.5;
  if (next.ttsRate > 2.0) next.ttsRate = 2.0;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
  } catch {}
  return next;
}

/* ── Проводка ввода (бывший voiceInput.ts, Фаза 1: один файл голоса) ── */

let voiceMod: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  voiceMod = require("expo-speech-recognition").ExpoSpeechRecognitionModule;
} catch {
  voiceMod = null;
}

/** Доступен ли голосовой ввод на этом устройстве. */
export function voiceInputAvailable(): boolean {
  try {
    return !!voiceMod && typeof voiceMod.start === "function";
  } catch {
    return false;
  }
}

/** Запросить доступ к микрофону. Возвращает granted. */
export async function requestVoicePermission(): Promise<boolean> {
  if (!voiceInputAvailable()) return false;
  try {
    const perm = await voiceMod.requestPermissionsAsync().catch(() => null);
    if (!perm) return Platform.OS === "web"; // web спрашивает сам при start
    return perm.granted !== false;
  } catch {
    return false;
  }
}

/** Начать прослушивание. lang: ru-RU / en-US. */
export function startListening(lang: string): void {
  if (!voiceInputAvailable()) return;
  try {
    voiceMod.start({ lang, interimResults: true, addsPunctuation: true });
  } catch {}
}

/** Остановить (ждёт финальный результат). */
export function stopListening(): void {
  if (!voiceInputAvailable()) return;
  try {
    voiceMod.stop();
  } catch {}
}

/** Прервать без результата (размонтирование экрана). */
export function abortListening(): void {
  if (!voiceInputAvailable()) return;
  try {
    voiceMod.abort();
  } catch {}
}

/** Сырой модуль — для useSpeechRecognitionEvent в UI. */
export function voiceModule(): any {
  return voiceMod;
}
