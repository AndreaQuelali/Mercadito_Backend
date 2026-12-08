import { ENV } from "../../config/env.config";
import { KvStore } from "./kv";

const TWO_DAYS = 2 * 24 * 60 * 60;

export type BudgetResult = { allowed: true } | { allowed: false; scope: "user" | "total"; message: string };

const day = (now: Date) => now.toISOString().slice(0, 10);
const userKey = (userId: string, now: Date) => `assistant:spend:${userId}:${day(now)}`;
const totalKey = (now: Date) => `assistant:spend:total:${day(now)}`;

export const USER_LIMIT_MESSAGE = "Llegaste al límite diario del asistente. Podrás usarlo de nuevo mañana.";
export const TOTAL_LIMIT_MESSAGE = "El asistente alcanzó su límite de uso de hoy. Vuelve a intentarlo mañana.";

/** Tokens spent today (UTC) by this user and by everyone, against ASSISTANT_DAILY_TOKENS_*. A limit of 0 is off. */
export async function checkAssistantBudget(
  userId: string,
  store: KvStore,
  now: Date = new Date(),
  limits = { perUser: ENV.ASSISTANT_DAILY_TOKENS_PER_USER, total: ENV.ASSISTANT_DAILY_TOKENS_TOTAL }
): Promise<BudgetResult> {
  try {
    if (limits.total > 0 && Number((await store.get(totalKey(now))) ?? 0) >= limits.total) {
      return { allowed: false, scope: "total", message: TOTAL_LIMIT_MESSAGE };
    }
    if (limits.perUser > 0 && Number((await store.get(userKey(userId, now))) ?? 0) >= limits.perUser) {
      return { allowed: false, scope: "user", message: USER_LIMIT_MESSAGE };
    }
  } catch (error) {
    // A broken counter must not take the assistant down; the per-minute limit still applies
    console.warn("[assistant] could not read the daily budget:", (error as Error).message);
  }
  return { allowed: true };
}

/** Adds the tokens of one model call to today's counters */
export async function recordAssistantSpend(userId: string, tokens: number, store: KvStore, now: Date = new Date()): Promise<void> {
  if (!(tokens > 0)) return;
  try {
    for (const key of [userKey(userId, now), totalKey(now)]) {
      const total = await store.incrBy(key, tokens);
      if (total === tokens) await store.expire(key, TWO_DAYS);
    }
  } catch (error) {
    console.warn("[assistant] could not record the spend:", (error as Error).message);
  }
}
