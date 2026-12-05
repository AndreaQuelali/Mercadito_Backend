import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";

vi.mock("../config/prisma", () => ({
  default: {
    orderItem: { findFirst: vi.fn(), findMany: vi.fn() },
    review: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      aggregate: vi.fn(),
      groupBy: vi.fn(),
    },
    product: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  prisma: { $connect: vi.fn() },
}));
vi.mock("../tools/notify.tool", () => ({ notifyNewReview: vi.fn() }));
vi.mock("../tools/embeddingQueue.tool", () => ({ enqueueProductEmbedding: vi.fn() }));

import prisma from "../config/prisma";
import { ENV } from "../config/env.config";
import reviewRouter from "../modules/reviews/reviews.routes";
import { withRatings } from "../modules/reviews/ratings";
import { getProductByIdService, readProductService } from "../modules/products/products.service";

const db = prisma as any;
const app = express();
app.use(express.json());
app.use("/review", reviewRouter);

const token = (sub: string) => jwt.sign({ sub }, ENV.JWT_SECRET, { expiresIn: "5m" });
const asUser = (sub = "u1") => ({ Authorization: `Bearer ${token(sub)}` });

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  userId: "u1",
  productId: 5,
  rating: 4,
  comment: "Bueno",
  createdAt: new Date("2026-12-01T10:00:00Z"),
  updatedAt: new Date("2026-12-01T10:00:00Z"),
  user: { firstName: "Ana", lastName: "Quelali" },
  ...over,
});

beforeEach(() => vi.resetAllMocks());

describe("GET /review/product/:productId (paginated)", () => {
  it("returns a page with the average and the count, and shows only the initial of the last name", async () => {
    db.review.findMany.mockResolvedValue([row()]);
    db.review.aggregate.mockResolvedValue({ _avg: { rating: 4.26 }, _count: { _all: 23 } });

    const res = await request(app).get("/review/product/5?page=2&limit=10");

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ page: 2, limit: 10, total: 23, count: 23, average: 4.3 });
    expect(res.body.data.items[0].user).toEqual({ firstName: "Ana", lastName: "Q." });
    expect(res.body.data.items[0]).not.toHaveProperty("userId");
    expect(db.review.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10, where: { productId: 5 } })
    );
  });

  it("answers average null when there are no reviews", async () => {
    db.review.findMany.mockResolvedValue([]);
    db.review.aggregate.mockResolvedValue({ _avg: { rating: null }, _count: { _all: 0 } });

    const res = await request(app).get("/review/product/5");

    expect(res.body.data).toMatchObject({ items: [], total: 0, average: null, page: 1, limit: 10 });
  });

  it("rejects a bad product id or page", async () => {
    expect((await request(app).get("/review/product/abc")).status).toBe(400);
    expect((await request(app).get("/review/product/5?page=0")).status).toBe(400);
    expect((await request(app).get("/review/product/5?limit=500")).status).toBe(400);
  });
});

describe("GET /review/product/:productId/mine", () => {
  it("requires a session", async () => {
    expect((await request(app).get("/review/product/5/mine")).status).toBe(401);
  });

  it("returns the own review when there is one", async () => {
    db.review.findUnique.mockResolvedValue(row());
    const res = await request(app).get("/review/product/5/mine").set(asUser());

    expect(res.body.data.canReview).toBe(false);
    expect(res.body.data.review.id).toBe(1);
    expect(db.orderItem.findFirst).not.toHaveBeenCalled();
  });

  it("can review when the product was delivered and not reviewed yet", async () => {
    db.review.findUnique.mockResolvedValue(null);
    db.orderItem.findFirst.mockResolvedValue({ id: 1 });
    const res = await request(app).get("/review/product/5/mine").set(asUser());

    expect(res.body.data).toEqual({ canReview: true, review: null });
  });

  it("cannot review before the order is delivered", async () => {
    db.review.findUnique.mockResolvedValue(null);
    db.orderItem.findFirst.mockResolvedValue(null);
    const res = await request(app).get("/review/product/5/mine").set(asUser());

    expect(res.body.data).toEqual({ canReview: false, review: null });
  });
});

describe("GET /review/pending", () => {
  it("lists delivered products without a review", async () => {
    db.orderItem.findMany.mockResolvedValue([{ productId: 5 }, { productId: 6 }]);
    db.review.findMany.mockResolvedValue([{ productId: 6 }]);

    const res = await request(app).get("/review/pending").set(asUser());

    expect(res.body.data).toEqual([5]);
    expect((await request(app).get("/review/pending")).status).toBe(401);
  });
});

describe("PATCH and DELETE /review/:id (author only)", () => {
  it("lets the author edit the rating and the comment", async () => {
    db.review.findUnique.mockResolvedValue(row());
    db.review.update.mockResolvedValue(row({ rating: 2, comment: "Cambió" }));

    const res = await request(app).patch("/review/1").set(asUser("u1")).send({ rating: 2, comment: "Cambió" });

    expect(res.status).toBe(200);
    expect(db.review.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { rating: 2, comment: "Cambió" } });
    expect(res.body.data.rating).toBe(2);
  });

  it("answers 403 to another user and 404 to a review that does not exist", async () => {
    db.review.findUnique.mockResolvedValueOnce(row({ userId: "someone-else" }));
    const other = await request(app).patch("/review/1").set(asUser("u1")).send({ rating: 1 });
    expect(other.status).toBe(403);
    expect(db.review.update).not.toHaveBeenCalled();

    db.review.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).delete("/review/99").set(asUser())).status).toBe(404);
  });

  it("validates the body: rating 1 to 5, comment up to 500, at least one field", async () => {
    expect((await request(app).patch("/review/1").set(asUser()).send({ rating: 6 })).status).toBe(400);
    expect((await request(app).patch("/review/1").set(asUser()).send({ comment: "x".repeat(501) })).status).toBe(400);
    expect((await request(app).patch("/review/1").set(asUser()).send({})).status).toBe(400);
  });

  it("lets the author delete, and refuses another user", async () => {
    db.review.findUnique.mockResolvedValueOnce(row());
    db.review.delete.mockResolvedValue(row());
    expect((await request(app).delete("/review/1").set(asUser("u1"))).status).toBe(200);
    expect(db.review.delete).toHaveBeenCalledWith({ where: { id: 1 } });

    db.review.findUnique.mockResolvedValueOnce(row({ userId: "someone-else" }));
    expect((await request(app).delete("/review/1").set(asUser("u1"))).status).toBe(403);
    expect(db.review.delete).toHaveBeenCalledTimes(1);
  });

  it("requires a session", async () => {
    expect((await request(app).patch("/review/1").send({ rating: 3 })).status).toBe(401);
    expect((await request(app).delete("/review/1")).status).toBe(401);
  });
});

describe("rating summaries in the catalog", () => {
  it("withRatings uses ONE aggregated query for all the products", async () => {
    db.review.groupBy.mockResolvedValue([
      { productId: 1, _avg: { rating: 4.5 }, _count: { _all: 2 } },
      { productId: 3, _avg: { rating: 3.04 }, _count: { _all: 5 } },
    ]);

    const out = await withRatings([{ id: 1 }, { id: 2 }, { id: 3 }]);

    expect(db.review.groupBy).toHaveBeenCalledTimes(1);
    expect(out).toEqual([
      { id: 1, ratingAverage: 4.5, ratingCount: 2 },
      { id: 2, ratingAverage: null, ratingCount: 0 },
      { id: 3, ratingAverage: 3, ratingCount: 5 },
    ]);
  });

  it("does not query for an empty list and survives a failing aggregate", async () => {
    expect(await withRatings([])).toEqual([]);
    expect(db.review.groupBy).not.toHaveBeenCalled();

    db.review.groupBy.mockRejectedValue(new Error("db down"));
    const out = await withRatings([{ id: 1 }]);
    expect(out).toEqual([{ id: 1, ratingAverage: null, ratingCount: 0 }]);
  });

  it("GET /product adds ratingAverage and ratingCount with a single review query", async () => {
    db.product.findMany.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    db.review.groupBy.mockResolvedValue([{ productId: 2, _avg: { rating: 5 }, _count: { _all: 1 } }]);

    const result = await readProductService();

    expect(db.review.groupBy).toHaveBeenCalledTimes(1);
    expect(result.data).toEqual([
      { id: 1, ratingAverage: null, ratingCount: 0 },
      { id: 2, ratingAverage: 5, ratingCount: 1 },
    ]);
  });

  it("GET /product/:id adds the rating of that product", async () => {
    db.product.findUnique.mockResolvedValue({ id: 7, name: "Pan" });
    db.review.groupBy.mockResolvedValue([{ productId: 7, _avg: { rating: 4 }, _count: { _all: 3 } }]);

    const result = await getProductByIdService(7);

    expect(result.data).toMatchObject({ id: 7, name: "Pan", ratingAverage: 4, ratingCount: 3 });
  });
});
