import IORedis from "ioredis";
import { ENV } from "../../config/env.config";

/** Failed logins per email: after LOGIN_MAX_ATTEMPTS the account is locked for LOGIN_LOCK_SECONDS (SPEC 23) */
export interface LockoutStore {
  get(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  ttl(key: string): Promise<number>;
  del(key: string): Promise<unknown>;
}

let redis: IORedis | null = null;
const defaultStore = (): LockoutStore => {
  if (!redis) {
    redis = new IORedis({ host: ENV.REDIS_HOST, port: Number(ENV.REDIS_PORT), maxRetriesPerRequest: null });
  }
  return redis;
};

const key = (email: string) => `login-fail:${email.trim().toLowerCase()}`;

/** Seconds to wait, or 0 when the email can try. Fails open if Redis is down. */
export async function loginLockedFor(email: string, store: LockoutStore = defaultStore()): Promise<number> {
  try {
    const count = Number((await store.get(key(email))) ?? 0);
    if (count < ENV.LOGIN_MAX_ATTEMPTS) return 0;
    const ttl = await store.ttl(key(email));
    return ttl > 0 ? ttl : ENV.LOGIN_LOCK_SECONDS;
  } catch (error) {
    console.warn("[auth] could not check the login lock:", (error as Error).message);
    return 0;
  }
}

export async function registerLoginFailure(email: string, store: LockoutStore = defaultStore()): Promise<void> {
  try {
    const count = await store.incr(key(email));
    if (count === 1) await store.expire(key(email), ENV.LOGIN_LOCK_SECONDS);
  } catch (error) {
    console.warn("[auth] could not count the failed login:", (error as Error).message);
  }
}

export async function clearLoginFailures(email: string, store: LockoutStore = defaultStore()): Promise<void> {
  try {
    await store.del(key(email));
  } catch {
    // nothing to clear if Redis is down
  }
}
