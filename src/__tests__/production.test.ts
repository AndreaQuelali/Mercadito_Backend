import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";

const redisMock = vi.hoisted(() => ({
  status: "ready",
  connect: vi.fn(),
  ping: vi.fn(),
}));
vi.mock("ioredis", () => ({ default: vi.fn(function () { return redisMock; }) }));
vi.mock("../config/prisma", () => ({ default: { $queryRaw: vi.fn() } }));

import prisma from "../config/prisma";
import { productionEnvProblems, assertProductionEnv } from "../config/productionEnv";
import { jsonLine, installJsonConsole } from "../tools/logger";
import { healthCheckController } from "../modules/healthCheck/healthCheck.controller";

const db = prisma as any;

const goodEnv = {
  JWT_SECRET: "a-long-random-secret-with-more-than-32-chars",
  PWD_SECRET: "another-long-random-secret-with-32-chars-plus",
  DATABASE_URL: "postgresql://u:p@db:5432/mercadito",
  REDIS_HOST: "redis",
  CORS_ORIGIN: "https://mercadito.example",
  APP_URL: "https://mercadito.example",
  SMTP_HOST: "smtp.example.com",
  SMTP_FROM: "Mercadito <no-reply@mercadito.example>",
  STORAGE_DRIVER: "s3",
  S3_BUCKET: "bucket",
  S3_ACCESS_KEY: "key",
  S3_SECRET_KEY: "secret",
  PUBLIC_UPLOADS_URL: "https://cdn.mercadito.example",
};

describe("production environment (SPEC 16)", () => {
  it("accepts a complete, safe configuration", () => {
    expect(productionEnvProblems(goodEnv)).toEqual([]);
    expect(() => assertProductionEnv(goodEnv)).not.toThrow();
  });

  it.each([
    ["JWT_SECRET", undefined, "JWT_SECRET is required"],
    ["JWT_SECRET", "secretKey", "JWT_SECRET still has an example value"],
    ["JWT_SECRET", "too-short", "at least 32 characters"],
    ["PWD_SECRET", "secretPwd", "PWD_SECRET still has an example value"],
    ["DATABASE_URL", undefined, "DATABASE_URL is required"],
    ["CORS_ORIGIN", undefined, "CORS_ORIGIN is required"],
    ["CORS_ORIGIN", "*", "not *"],
    ["APP_URL", "http://localhost:4200", "not localhost"],
    ["APP_URL", "http://mercadito.example", "must use https"],
    ["SMTP_HOST", undefined, "SMTP_HOST is required"],
    ["SMTP_FROM", undefined, "SMTP_FROM is required"],
    ["STORAGE_DRIVER", "local", "STORAGE_DRIVER must be s3"],
    ["S3_BUCKET", undefined, "S3_BUCKET is required"],
  ])("refuses %s = %s", (key, value, expected) => {
    const env = { ...goodEnv, [key]: value } as Record<string, string | undefined>;
    expect(productionEnvProblems(env).join("\n")).toContain(expected);
    expect(() => assertProductionEnv(env)).toThrow("Unsafe production configuration");
  });

  it("lists every problem at once", () => {
    expect(productionEnvProblems({}).length).toBeGreaterThanOrEqual(8);
  });

  describe("at startup", () => {
    const saved = { ...process.env };
    beforeEach(() => vi.resetModules());
    afterEach(() => {
      process.env = { ...saved };
    });

    it("env.config throws in production with the example secret", async () => {
      Object.assign(process.env, { ...goodEnv, NODE_ENV: "production", JWT_SECRET: "secretKey" });
      await expect(import("../config/env.config")).rejects.toThrow("JWT_SECRET still has an example value");
    });

    it("env.config throws in production without CORS_ORIGIN", async () => {
      Object.assign(process.env, { ...goodEnv, NODE_ENV: "production" });
      process.env.CORS_ORIGIN = ""; // defined, so dotenv does not fill it from a local .env
      await expect(import("../config/env.config")).rejects.toThrow("CORS_ORIGIN is required");
    });

    it("env.config loads in production with a safe configuration", async () => {
      Object.assign(process.env, { ...goodEnv, NODE_ENV: "production" });
      const { ENV } = await import("../config/env.config");
      expect(ENV.NODE_ENV).toBe("production");
    });
  });
});

describe("structured logs", () => {
  it("writes one JSON object with level, time and message", () => {
    const line = JSON.parse(jsonLine("info", ["server on port", 3000], new Date("2026-12-09T10:00:00Z")));
    expect(line).toEqual({ level: "info", time: "2026-12-09T10:00:00.000Z", msg: "server on port 3000" });
  });

  it("keeps the message and stack of an error", () => {
    const line = JSON.parse(jsonLine("error", [new Error("boom")]));
    expect(line.level).toBe("error");
    expect(line.msg).toBe("boom");
    expect(line.stack).toContain("Error: boom");
  });

  it("keeps an object as data", () => {
    expect(JSON.parse(jsonLine("info", [{ orderId: 4 }])).data).toEqual({ orderId: 4 });
  });

  it("installJsonConsole replaces the console methods with JSON output", () => {
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const target = { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Console;

    installJsonConsole(target);
    target.log("hello");
    target.error("bad");

    expect(JSON.parse(String(out.mock.calls[0][0])).msg).toBe("hello");
    expect(JSON.parse(String(err.mock.calls[0][0])).level).toBe("error");
    out.mockRestore();
    err.mockRestore();
  });
});

describe("GET /health checks the database and Redis", () => {
  const app = express();
  app.get("/health", healthCheckController);

  beforeEach(() => {
    vi.resetAllMocks();
    redisMock.status = "ready";
  });

  it("answers 200 when both answer", async () => {
    db.$queryRaw.mockResolvedValue([{ "?column?": 1 }]);
    redisMock.ping.mockResolvedValue("PONG");

    const res = await request(app).get("/health");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", checks: { database: "ok", redis: "ok" } });
  });

  it("answers 503 when the database is down", async () => {
    db.$queryRaw.mockRejectedValue(new Error("down"));
    redisMock.ping.mockResolvedValue("PONG");

    const res = await request(app).get("/health");

    expect(res.status).toBe(503);
    expect(res.body.checks).toEqual({ database: "down", redis: "ok" });
  });

  it("answers 503 when Redis is down", async () => {
    db.$queryRaw.mockResolvedValue([]);
    redisMock.ping.mockRejectedValue(new Error("down"));

    const res = await request(app).get("/health");

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "degraded", checks: { database: "ok", redis: "down" } });
  });
});
