import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express, { Router } from "express";
import request from "supertest";

vi.mock("ioredis", () => ({ default: vi.fn(function () { return {}; }) }));
vi.mock("bullmq", () => ({
  Queue: vi.fn(function () { return { add: vi.fn() }; }),
  Worker: vi.fn(function () { return { on: vi.fn() }; }),
}));
vi.mock("../config/prisma", () => ({
  default: {
    user: { findUnique: vi.fn(async ({ where }: any) => ({ id: where.id, role: "user", status: "active", password: "x" })) },
    seller: { findUnique: vi.fn(async () => null) },
  },
}));
const rate = vi.hoisted(() => ({ checkRateLimit: vi.fn() }));
vi.mock("../modules/search/searchRateLimit", async (orig) => ({ ...(await orig<object>()), checkRateLimit: rate.checkRateLimit }));
const lock = vi.hoisted(() => ({ loginLockedFor: vi.fn(), registerLoginFailure: vi.fn(), clearLoginFailures: vi.fn() }));
vi.mock("../modules/auth/loginLockout", () => lock);
const hash = vi.hoisted(() => ({ validatePassHash: vi.fn(), securePass: vi.fn() }));
vi.mock("../tools/crypto.tool", () => hash);
const tokens = vi.hoisted(() => ({ issueRefreshToken: vi.fn(async () => "refresh"), isSuspended: vi.fn(async () => false) }));
vi.mock("../tools/refreshToken.tool", async (orig) => ({ ...(await orig<object>()), ...tokens }));

import prisma from "../config/prisma";
import { generateAccessToken } from "../tools/jwt.tool";
import { endpoints } from "../docs/endpoints";
import { routeMounts } from "../config/server.routes";
import { loginService } from "../modules/auth/auth.service";
import { ipRateLimit } from "../middleware/rateLimit.middleware";
import {
  checkAssistantBudget,
  recordAssistantSpend,
  USER_LIMIT_MESSAGE,
  TOTAL_LIMIT_MESSAGE,
} from "../modules/assistant/assistantBudget";
import { createMemoryKv } from "../modules/assistant/kv";

const db = prisma as any;

describe("authorization by role on every protected route (SPEC 23)", () => {
  const app = express();
  app.use(express.json());
  for (const [prefix, router] of routeMounts) app.use(prefix, router as Router);

  const UUID = "11111111-1111-4111-8111-111111111111";
  const url = (path: string) => path.replace(/:\w+/g, (m) => (/id$/i.test(m) && m !== ":id" ? UUID : "1"));
  const protectedRoutes = endpoints.filter((e) => e.access !== "public");
  const userToken = generateAccessToken({ sub: UUID, email: "u@x.co", name: "U", role: "user", sellerId: null });

  it("covers a meaningful number of routes", () => {
    expect(protectedRoutes.length).toBeGreaterThan(40);
  });

  it.each(protectedRoutes.map((e) => [e.method, e.path, e.access] as const))(
    "%s %s (%s) answers 401 without a session",
    async (method, path) => {
      const res = await (request(app) as any)[method](url(path));
      expect(res.status).toBe(401);
    }
  );

  it.each(protectedRoutes.filter((e) => ["admin", "seller", "activeSeller", "adminOrActiveSeller"].includes(e.access)).map((e) => [e.method, e.path, e.access] as const))(
    "%s %s (%s) refuses a plain customer",
    async (method, path) => {
      db.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, role: "user", status: "active" }));
      const res = await (request(app) as any)[method](url(path)).set("Authorization", `Bearer ${userToken}`);
      expect([401, 403]).toContain(res.status);
    }
  );

  it("refuses a token signed with another secret", async () => {
    const res = await request(app).get("/admin/users").set("Authorization", "Bearer eyJhbGciOiJIUzI1NiJ9.e30.bad");
    expect(res.status).toBe(401);
  });
});

describe("login lockout (SPEC 23)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    lock.loginLockedFor.mockResolvedValue(0);
    db.user.findUnique.mockImplementation(async () => ({ id: UUID_U, email: "a@b.co", password: "h", status: "active", role: "user", seller: null }));
  });
  const UUID_U = "22222222-2222-4222-8222-222222222222";

  it("answers 429 with the wait and does not even look the user up while locked", async () => {
    lock.loginLockedFor.mockResolvedValue(600);
    const result = await loginService({ email: "a@b.co", password: "pw" } as any);
    expect(result).toMatchObject({ ok: false, status: 429, retryAfter: 600 });
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("counts a wrong password and an unknown email", async () => {
    hash.validatePassHash.mockResolvedValue(false);
    await loginService({ email: "a@b.co", password: "bad" } as any);
    db.user.findUnique.mockResolvedValueOnce(null);
    await loginService({ email: "nobody@b.co", password: "bad" } as any);
    expect(lock.registerLoginFailure).toHaveBeenCalledTimes(2);
    expect(lock.clearLoginFailures).not.toHaveBeenCalled();
  });

  it("a correct password clears the counter", async () => {
    hash.validatePassHash.mockResolvedValue(true);
    const result = await loginService({ email: "a@b.co", password: "ok" } as any);
    expect(result.ok).toBe(true);
    expect(lock.clearLoginFailures).toHaveBeenCalledWith("a@b.co");
  });
});

describe("login lockout counters", () => {
  it("lock after LOGIN_MAX_ATTEMPTS failures and ignore the case of the email", async () => {
    const real = await vi.importActual<typeof import("../modules/auth/loginLockout")>("../modules/auth/loginLockout");
    const { ENV } = await import("../config/env.config");
    const data = new Map<string, number>();
    const store = {
      get: async (k: string) => (data.has(k) ? String(data.get(k)) : null),
      incr: async (k: string) => data.set(k, (data.get(k) ?? 0) + 1).get(k)!,
      expire: vi.fn(),
      ttl: async () => 120,
      del: async (k: string) => data.delete(k),
    };
    for (let i = 0; i < ENV.LOGIN_MAX_ATTEMPTS; i++) {
      expect(await real.loginLockedFor("A@B.co", store)).toBe(0);
      await real.registerLoginFailure(i % 2 ? "a@b.co" : "A@B.co", store);
    }
    expect(await real.loginLockedFor("a@b.co", store)).toBe(120);
    await real.clearLoginFailures("a@b.co", store);
    expect(await real.loginLockedFor("a@b.co", store)).toBe(0);
  });

  it("fail open when Redis is down", async () => {
    const real = await vi.importActual<typeof import("../modules/auth/loginLockout")>("../modules/auth/loginLockout");
    const broken = { get: vi.fn().mockRejectedValue(new Error("down")), incr: vi.fn().mockRejectedValue(new Error("down")), expire: vi.fn(), ttl: vi.fn(), del: vi.fn().mockRejectedValue(new Error("down")) };
    expect(await real.loginLockedFor("a@b.co", broken)).toBe(0);
    await expect(real.registerLoginFailure("a@b.co", broken)).resolves.toBeUndefined();
    await expect(real.clearLoginFailures("a@b.co", broken)).resolves.toBeUndefined();
  });
});

describe("per-IP rate limit", () => {
  const app = express();
  app.use(ipRateLimit("t", () => 2, (req) => req.path === "/health"));
  app.get("/x", (_req, res) => res.send("ok"));
  app.get("/health", (_req, res) => res.send("ok"));

  beforeEach(() => rate.checkRateLimit.mockReset());

  it("lets requests through while the window allows them", async () => {
    rate.checkRateLimit.mockResolvedValue({ allowed: true, retryAfter: 0 });
    expect((await request(app).get("/x")).status).toBe(200);
    expect(rate.checkRateLimit.mock.calls[0][1]).toBe(2);
    expect(rate.checkRateLimit.mock.calls[0][0]).toContain("ip-rate:t:");
  });

  it("answers 429 with Retry-After when the window is full", async () => {
    rate.checkRateLimit.mockResolvedValue({ allowed: false, retryAfter: 42 });
    const res = await request(app).get("/x");
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("42");
  });

  it("never counts the routes it is told to skip", async () => {
    expect((await request(app).get("/health")).status).toBe(200);
    expect(rate.checkRateLimit).not.toHaveBeenCalled();
  });

  it("lets the request through if Redis fails", async () => {
    rate.checkRateLimit.mockResolvedValue(undefined); // a broken answer from Redis: reading it throws inside the middleware
    const next = vi.fn();
    const res = { status: vi.fn(), setHeader: vi.fn() };

    await ipRateLimit("t", () => 2)({ ip: "1.2.3.4", path: "/x" } as any, res as any, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe("security headers", () => {
  const saved = { ...process.env };
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    process.env = { ...saved };
  });

  it("are set on every response and the framework is not advertised", async () => {
    process.env.ENABLE_DOCS = "false";
    const { securityHeaders: headers } = await import("../config/security");
    const app = express();
    app.use(headers());
    app.get("/x", (_req, res) => res.send("ok"));

    const res = await request(app).get("/x");

    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBeDefined();
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(res.headers["strict-transport-security"]).toBeDefined();
  });

  it("leave the content policy off when the docs page is on", async () => {
    process.env.ENABLE_DOCS = "true";
    const { securityHeaders: headers } = await import("../config/security");
    const app = express();
    app.use(headers());
    app.get("/x", (_req, res) => res.send("ok"));

    expect((await request(app).get("/x")).headers["content-security-policy"]).toBeUndefined();
  });
});

describe("assistant daily budget", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const limits = { perUser: 1000, total: 5000 };

  it("allows a user under both limits", async () => {
    const kv = createMemoryKv();
    await recordAssistantSpend("u1", 400, kv, now);
    expect(await checkAssistantBudget("u1", kv, now, limits)).toEqual({ allowed: true });
  });

  it("stops one user at the per-user limit with a clear message, others keep going", async () => {
    const kv = createMemoryKv();
    await recordAssistantSpend("u1", 600, kv, now);
    await recordAssistantSpend("u1", 500, kv, now);

    expect(await checkAssistantBudget("u1", kv, now, limits)).toEqual({ allowed: false, scope: "user", message: USER_LIMIT_MESSAGE });
    expect(await checkAssistantBudget("u2", kv, now, limits)).toEqual({ allowed: true });
  });

  it("stops everyone at the global limit", async () => {
    const kv = createMemoryKv();
    for (const u of ["a", "b", "c", "d", "e"]) await recordAssistantSpend(u, 1000, kv, now);

    expect(await checkAssistantBudget("newcomer", kv, now, limits)).toEqual({ allowed: false, scope: "total", message: TOTAL_LIMIT_MESSAGE });
  });

  it("starts again the next UTC day and keeps the counters for two days", async () => {
    const kv = createMemoryKv();
    await recordAssistantSpend("u1", 2000, kv, now);
    expect(kv.ttls.get("assistant:spend:u1:2026-12-10")).toBe(172800);
    expect(kv.ttls.get("assistant:spend:total:2026-12-10")).toBe(172800);

    expect(await checkAssistantBudget("u1", kv, new Date("2026-12-11T00:00:01Z"), limits)).toEqual({ allowed: true });
  });

  it("a limit of 0 is off and a broken counter does not block the assistant", async () => {
    const kv = createMemoryKv();
    await recordAssistantSpend("u1", 10 ** 9, kv, now);
    expect(await checkAssistantBudget("u1", kv, now, { perUser: 0, total: 0 })).toEqual({ allowed: true });

    const broken = { ...kv, get: vi.fn().mockRejectedValue(new Error("down")) };
    expect(await checkAssistantBudget("u1", broken, now, limits)).toEqual({ allowed: true });
  });
});

describe("ASSISTANT_ENABLED switch", () => {
  const saved = { ...process.env };
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    process.env = { ...saved };
  });

  it.each([["false", false], ["0", false], ["off", false], ["true", true], ["", true]])("ASSISTANT_ENABLED=%s -> %s", async (value, enabled) => {
    process.env.ASSISTANT_ENABLED = value;
    process.env.LLM_PROVIDER = "fake";
    process.env.NODE_ENV = "test";
    const { llmEnabled } = await import("../modules/assistant/llm");
    expect(llmEnabled()).toBe(enabled);
  });
});
