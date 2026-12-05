import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";

const search = vi.hoisted(() => ({ searchProductsService: vi.fn() }));
const limiter = vi.hoisted(() => ({ checkSearchRateLimit: vi.fn() }));
vi.mock("../modules/search/search.service", () => search);
vi.mock("../modules/search/searchRateLimit", () => limiter);

import { ENV } from "../config/env.config";
import { optionalSesionUser } from "../middleware/userSesion.middleware";
import { searchProducts } from "../modules/search/search.controller";

const app = express();
app.get("/product/search", optionalSesionUser, searchProducts);

const token = (sub = "u1") => jwt.sign({ sub }, ENV.JWT_SECRET, { expiresIn: "5m" });

describe("GET /product/search access (SPEC 19)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    search.searchProductsService.mockResolvedValue({ mode: "hybrid", items: [{ id: 1 }] });
    limiter.checkSearchRateLimit.mockResolvedValue({ allowed: true, retryAfter: 0 });
  });

  it("lets a visitor search and limits them by IP with the stricter limit", async () => {
    const res = await request(app).get("/product/search?q=ensalada");

    expect(res.status).toBe(200);
    expect(res.body.data.items).toEqual([{ id: 1 }]);
    const [key, limit] = limiter.checkSearchRateLimit.mock.calls[0];
    expect(key).toMatch(/^ip:/);
    expect(limit).toBe(ENV.SEARCH_RATE_LIMIT_PER_MIN_IP);
  });

  it("limits a logged-in user by their id with the default limit, as before", async () => {
    const res = await request(app).get("/product/search?q=ensalada").set("Authorization", `Bearer ${token("u7")}`);

    expect(res.status).toBe(200);
    expect(limiter.checkSearchRateLimit).toHaveBeenCalledWith("u7");
  });

  it("treats an invalid or expired token as a visitor instead of answering 401", async () => {
    const res = await request(app).get("/product/search?q=ensalada").set("Authorization", "Bearer not-a-token");

    expect(res.status).toBe(200);
    expect(limiter.checkSearchRateLimit.mock.calls[0][0]).toMatch(/^ip:/);
  });

  it("answers 429 with Retry-After when the visitor goes over the limit", async () => {
    limiter.checkSearchRateLimit.mockResolvedValue({ allowed: false, retryAfter: 42 });

    const res = await request(app).get("/product/search?q=ensalada");

    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("42");
    expect(search.searchProductsService).not.toHaveBeenCalled();
  });

  it("still validates the query before searching", async () => {
    const res = await request(app).get("/product/search");

    expect(res.status).toBe(400);
    expect(search.searchProductsService).not.toHaveBeenCalled();
  });
});
