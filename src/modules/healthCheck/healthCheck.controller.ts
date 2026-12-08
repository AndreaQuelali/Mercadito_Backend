import { Request, Response } from "express";
import IORedis from "ioredis";
import prisma from "../../config/prisma";
import { ENV } from "../../config/env.config";

const CHECK_TIMEOUT_MS = 2000;

const withTimeout = <T>(work: Promise<T>): Promise<T> =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), CHECK_TIMEOUT_MS)),
  ]);

// One connection for the checks, created on the first call (importing never opens a socket)
let redis: IORedis | null = null;
const getRedis = () =>
  (redis ??= new IORedis({
    host: ENV.REDIS_HOST,
    port: Number(ENV.REDIS_PORT),
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  }));

async function check(run: () => Promise<unknown>): Promise<"ok" | "down"> {
  try {
    await withTimeout(run());
    return "ok";
  } catch {
    return "down";
  }
}

/** 200 when the database and Redis answer, 503 otherwise (so the orchestrator restarts or stops routing) */
export const healthCheckController = async (_req: Request, res: Response) => {
  const [database, cache] = await Promise.all([
    check(() => prisma.$queryRaw`SELECT 1`),
    check(async () => {
      const client = getRedis();
      if (client.status === "wait" || client.status === "end") await client.connect();
      return client.ping();
    }),
  ]);
  const healthy = database === "ok" && cache === "ok";
  res.status(healthy ? 200 : 503).send({ status: healthy ? "ok" : "degraded", checks: { database, redis: cache } });
};
