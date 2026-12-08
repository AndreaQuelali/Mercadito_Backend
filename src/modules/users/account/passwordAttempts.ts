import IORedis from "ioredis";
import { ENV } from "../../../config/env.config";

/** Counter of wrong current-password attempts per user, shared by every sensitive account action */
export interface AttemptStore {
  get(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  ttl(key: string): Promise<number>;
  del(key: string): Promise<unknown>;
}

let redis: IORedis | null = null;
const defaultStore = (): AttemptStore => {
  if (!redis) {
    redis = new IORedis({ host: ENV.REDIS_HOST, port: Number(ENV.REDIS_PORT), maxRetriesPerRequest: null });
  }
  return redis;
};

const key = (userId: string) => `pwd-attempts:${userId}`;

/** Seconds the user must wait, or 0 when they can try */
export async function lockedForSeconds(userId: string, store: AttemptStore = defaultStore()): Promise<number> {
  const count = Number((await store.get(key(userId))) ?? 0);
  if (count < ENV.PASSWORD_MAX_ATTEMPTS) return 0;
  const ttl = await store.ttl(key(userId));
  return ttl > 0 ? ttl : ENV.PASSWORD_ATTEMPT_WINDOW_SECONDS;
}

export async function registerFailedAttempt(userId: string, store: AttemptStore = defaultStore()): Promise<void> {
  const count = await store.incr(key(userId));
  if (count === 1) await store.expire(key(userId), ENV.PASSWORD_ATTEMPT_WINDOW_SECONDS);
}

export async function clearAttempts(userId: string, store: AttemptStore = defaultStore()): Promise<void> {
  await store.del(key(userId));
}
