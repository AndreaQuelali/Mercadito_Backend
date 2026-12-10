import { ENV } from "../../config/env.config";
import { RateLimitResult } from "../search/searchRateLimit";
import { KvStore } from "./kv";

const WINDOW_SECONDS = 60;
const TWO_DAYS = 2 * 24 * 60 * 60;

export type VoiceKind = "stt" | "tts";

/** Fixed window per user and kind. Its own keys: dictations never spend the chat quota and vice versa */
export async function checkVoiceRateLimit(
  userId: string,
  kind: VoiceKind,
  store: KvStore,
  limit: number = ENV.VOICE_RATE_LIMIT_PER_MIN
): Promise<RateLimitResult> {
  const key = `voice-rate:${kind}:${userId}`;
  const count = await store.incr(key);
  if (count === 1) await store.expire(key, WINDOW_SECONDS);
  if (count <= limit) return { allowed: true, retryAfter: 0 };
  const ttl = await store.ttl(key);
  if (ttl < 0) await store.expire(key, WINDOW_SECONDS); // a key without TTL would block forever
  return { allowed: false, retryAfter: ttl > 0 ? ttl : WINDOW_SECONDS };
}

const day = (now: Date) => now.toISOString().slice(0, 10);
const dailyKey = (kind: VoiceKind, userId: string, now: Date) => `voice-daily:${kind}:${userId}:${day(now)}`;

/** Seconds until the next UTC midnight, when the daily counters start over */
export const secondsUntilTomorrow = (now: Date): number =>
  Math.max(1, Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000));

export const DAILY_LIMIT_MESSAGE = "Llegaste al límite diario de voz. Puedes seguir escribiendo; la voz vuelve mañana.";

const dailyLimit = (kind: VoiceKind) => (kind === "stt" ? ENV.VOICE_DAILY_STT_SECONDS : ENV.VOICE_DAILY_TTS_CHARS);

/** Today's (UTC) usage against the cap: seconds transcribed ("stt") or characters synthesized ("tts"). A cap of 0 is off. */
export async function checkVoiceDaily(
  userId: string,
  kind: VoiceKind,
  store: KvStore,
  now: Date = new Date(),
  limit: number = dailyLimit(kind)
): Promise<RateLimitResult> {
  if (!(limit > 0)) return { allowed: true, retryAfter: 0 };
  try {
    if (Number((await store.get(dailyKey(kind, userId, now))) ?? 0) >= limit) {
      return { allowed: false, retryAfter: secondsUntilTomorrow(now) };
    }
  } catch (error) {
    // A broken counter must not take the voice down; the per-minute limit still applies
    console.warn("[assistant] could not read the voice daily cap:", (error as Error).message);
  }
  return { allowed: true, retryAfter: 0 };
}

/** Adds what a successful call used (seconds or characters) to today's counter */
export async function recordVoiceUsage(
  userId: string,
  kind: VoiceKind,
  amount: number,
  store: KvStore,
  now: Date = new Date()
): Promise<void> {
  if (!(amount > 0)) return;
  try {
    const key = dailyKey(kind, userId, now);
    const total = await store.incrBy(key, Math.ceil(amount));
    if (total === Math.ceil(amount)) await store.expire(key, TWO_DAYS);
  } catch (error) {
    console.warn("[assistant] could not record the voice usage:", (error as Error).message);
  }
}
