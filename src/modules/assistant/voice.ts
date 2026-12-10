import OpenAI, { toFile } from "openai";
import { ENV } from "../../config/env.config";
import { llmEnabled } from "./llm";

/**
 * Voice channel of the assistant (SPEC 24). The voice is only another way in and out: the audio becomes text
 * and goes through POST /assistant/messages. Nothing here stores audio or logs its content or the transcript.
 */

export interface SpeechClient {
  /** Audio in, Spanish text out */
  transcribe(audio: Buffer, mimeType: string): Promise<string>;
  /** Text in, MP3 out */
  synthesize(text: string): Promise<Buffer>;
}

export class VoiceError extends Error {
  constructor(
    message: string,
    public readonly code: "not_configured" | "timeout" | "provider_error"
  ) {
    super(message);
    this.name = "VoiceError";
  }
}

export const ALLOWED_AUDIO_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"] as const;

/** Said at the end of the audio when the reply carries pending actions. Fixed here so it never depends on the model */
export const CONFIRM_ON_SCREEN_PHRASE = "Revisa y confirma en pantalla";

export const MIN_TRANSCRIPT_LENGTH = 2;
export const MAX_SPEECH_CHARS = 1500;
/** Cleaned text is cut to this size at the last sentence end */
const SPEECH_TRIM_CHARS = 1200;

/** Lowercase media type without parameters ("audio/webm;codecs=opus" -> "audio/webm"); null if not allowed */
export function normalizeAudioType(contentType: string | undefined): (typeof ALLOWED_AUDIO_TYPES)[number] | null {
  const base = (contentType ?? "").split(";")[0].trim().toLowerCase();
  return (ALLOWED_AUDIO_TYPES as readonly string[]).includes(base) ? (base as (typeof ALLOWED_AUDIO_TYPES)[number]) : null;
}

/** Duration of a PCM WAV from its header, or null when the buffer is not a readable WAV */
export function wavDurationSeconds(audio: Buffer): number | null {
  if (audio.length < 44 || audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 12) !== "WAVE") return null;
  const byteRate = audio.readUInt32LE(28);
  if (!byteRate) return null;
  let offset = 12;
  while (offset + 8 <= audio.length) {
    const id = audio.toString("ascii", offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    if (id === "data") return Math.min(size, audio.length - offset - 8) / byteRate;
    offset += 8 + size + (size % 2);
  }
  return null;
}

/** Plain text for the voice: no Markdown, links or emojis, cut at a sentence end if too long. Pure. */
export function cleanTextForSpeech(input: string, maxChars: number = SPEECH_TRIM_CHARS): string {
  let t = input
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+•]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/(\*\*|__|~~)/g, "")
    .replace(/[*_]/g, "")
    .replace(/[\p{Extended_Pictographic}‍️\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}]/gu, "")
    .replace(/\s*\n+\s*/g, ". ")
    .replace(/\s+/g, " ")
    .replace(/([.!?¡¿:;,])(\s*\.)+/g, "$1")
    .replace(/^[\s.]+/, "")
    .trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), /[.!?]$/.test(cut) ? cut.length - 1 : -1);
    t = end > 0 ? cut.slice(0, end + 1) : cut;
  }
  return t.trim();
}

/** Cleaned text plus, when the reply has pending actions, the fixed phrase (always added, even after trimming) */
export function buildSpeechText(text: string, hasPendingActions: boolean): string {
  const clean = cleanTextForSpeech(text);
  if (!hasPendingActions) return clean;
  return clean ? `${clean} ${CONFIRM_ON_SCREEN_PHRASE}.` : `${CONFIRM_ON_SCREEN_PHRASE}.`;
}

// ---------- OpenAI ----------

/** The slice of the SDK this file uses, so tests can inject a mock */
export interface OpenAiAudioLike {
  audio: {
    transcriptions: {
      create(body: Record<string, unknown>, options?: Record<string, unknown>): Promise<{ text?: string }>;
    };
    speech: {
      create(body: Record<string, unknown>, options?: Record<string, unknown>): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
    };
  };
}

const EXTENSIONS: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4", "audio/wav": "wav" };

const toVoiceError = (error: unknown): VoiceError => {
  if (error instanceof VoiceError) return error;
  const e = error as { name?: string; message?: string };
  const timedOut = e?.name === "APIConnectionTimeoutError" || e?.name === "AbortError" || /timed? ?out/i.test(e?.message ?? "");
  return new VoiceError(e?.message ?? "OpenAI audio request failed", timedOut ? "timeout" : "provider_error");
};

export function createOpenAiSpeechClient(
  sdk: OpenAiAudioLike,
  models: { stt: string; tts: string; voice: string },
  timeoutMs: number
): SpeechClient {
  return {
    async transcribe(audio, mimeType) {
      try {
        const file = await toFile(audio, `audio.${EXTENSIONS[mimeType] ?? "webm"}`, { type: mimeType });
        const res = await sdk.audio.transcriptions.create(
          { file, model: models.stt, language: "es", response_format: "json" },
          { timeout: timeoutMs, maxRetries: 0 }
        );
        return (res.text ?? "").trim();
      } catch (error) {
        throw toVoiceError(error);
      }
    },
    async synthesize(text) {
      try {
        const res = await sdk.audio.speech.create(
          { model: models.tts, voice: models.voice, input: text, response_format: "mp3" },
          { timeout: timeoutMs, maxRetries: 0 }
        );
        return Buffer.from(await res.arrayBuffer());
      } catch (error) {
        throw toVoiceError(error);
      }
    },
  };
}

// ---------- Fake (tests only) ----------

/** One MPEG-1 Layer III frame of silence (128 kbps, 44.1 kHz, 417 bytes), repeated */
export const SILENT_MP3 = Buffer.concat(
  Array.from({ length: 4 }, () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)]))
);

/**
 * Deterministic provider: audio that starts with "fake:" transcribes to the rest of the bytes as text,
 * any other audio to a fixed phrase; synthesis always returns silence.
 */
export function createFakeSpeechClient(): SpeechClient {
  return {
    async transcribe(audio) {
      const raw = audio.toString("utf8");
      return raw.startsWith("fake:") ? raw.slice(5).trim() : "busca tomate";
    },
    async synthesize() {
      return Buffer.from(SILENT_MP3);
    },
  };
}

// ---------- Factory ----------

export function voiceEnabled(): boolean {
  return ENV.VOICE_ENABLED && llmEnabled();
}

let cached: SpeechClient | null = null;
export function getSpeechClient(): SpeechClient {
  if (cached) return cached;
  if (ENV.LLM_PROVIDER === "fake") {
    cached = createFakeSpeechClient();
  } else {
    if (!ENV.OPENAI_API_KEY) throw new VoiceError("OPENAI_API_KEY is not set", "not_configured");
    const sdk = new OpenAI({ apiKey: ENV.OPENAI_API_KEY, maxRetries: 0, timeout: ENV.ASSISTANT_TIMEOUT_MS });
    cached = createOpenAiSpeechClient(
      sdk as unknown as OpenAiAudioLike,
      { stt: ENV.OPENAI_STT_MODEL, tts: ENV.OPENAI_TTS_MODEL, voice: ENV.OPENAI_TTS_VOICE },
      ENV.ASSISTANT_TIMEOUT_MS
    );
  }
  return cached;
}
