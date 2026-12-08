import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../config/prisma", () => ({
  default: {
    orderItem: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

import { bucketForRange, previousRange, getSellerSalesService } from "../modules/sellers/sellers.service";
import { SalesQuerySchema } from "../modules/sellers/schemas/sales.schema";
import prisma from "../config/prisma";

const db = prisma as any;

beforeEach(() => vi.resetAllMocks());

const line = (over: Partial<any> = {}) => ({
  productId: 1,
  quantity: 2,
  price: "10.50",
  product: { name: "Tomate" },
  order: { id: 100, status: "delivered" },
  ...over,
});

describe("getSellerSalesService", () => {
  it("only reads the seller's own items", async () => {
    db.orderItem.findMany.mockResolvedValue([]);

    await getSellerSalesService("seller-1", {});

    expect(db.orderItem.findMany.mock.calls[0][0].where).toEqual({
      product: { sellerId: "seller-1" },
    });
  });

  it("filters by the creation date of the order when a range is given", async () => {
    db.orderItem.findMany.mockResolvedValue([]);
    const from = new Date("2026-01-01T00:00:00Z");
    const to = new Date("2026-01-31T23:59:59.999Z");

    await getSellerSalesService("seller-1", { from, to });

    expect(db.orderItem.findMany.mock.calls[0][0].where).toEqual({
      product: { sellerId: "seller-1" },
      order: { createdAt: { gte: from, lte: to } },
    });
  });

  it("supports an open-ended range", async () => {
    db.orderItem.findMany.mockResolvedValue([]);
    const from = new Date("2026-01-01T00:00:00Z");

    await getSellerSalesService("seller-1", { from });

    expect(db.orderItem.findMany.mock.calls[0][0].where.order).toEqual({ createdAt: { gte: from } });
  });

  it("returns zeros and every status for a seller without sales", async () => {
    db.orderItem.findMany.mockResolvedValue([]);

    const result = await getSellerSalesService("seller-1", {});

    expect(result.ok).toBe(true);
    expect(result.data).toEqual({
      range: { from: null, to: null },
      total: "0.00",
      ordersCount: 0,
      unitsSold: 0,
      ordersByStatus: { pending: 0, paid: 0, confirmed: 0, shipped: 0, delivered: 0, cancelled: 0 },
      topProducts: [],
      series: { bucket: "month", points: [] },
      previous: null,
    });
  });

  it("echoes the range as ISO strings", async () => {
    db.orderItem.findMany.mockResolvedValue([]);

    const result = await getSellerSalesService("s", {
      from: new Date("2026-01-01T00:00:00Z"),
      to: new Date("2026-01-31T23:59:59.999Z"),
    });

    expect(result.data.range).toEqual({
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-31T23:59:59.999Z",
    });
  });

  it("sums revenue of paid, confirmed, shipped and delivered orders only", async () => {
    db.orderItem.findMany.mockResolvedValue([
      line({ order: { id: 1, status: "pending" }, quantity: 5 }),
      line({ order: { id: 2, status: "cancelled" }, quantity: 5 }),
      line({ order: { id: 3, status: "paid" }, quantity: 1 }),
      line({ order: { id: 4, status: "confirmed" }, quantity: 1 }),
      line({ order: { id: 5, status: "shipped" }, quantity: 1 }),
      line({ order: { id: 6, status: "delivered" }, quantity: 1 }),
    ]);

    const result = await getSellerSalesService("s", {});

    expect(result.data.total).toBe("42.00"); // 4 units x 10.50
    expect(result.data.unitsSold).toBe(4);
    expect(result.data.ordersCount).toBe(4);
  });

  it("counts an order once even when it has several of the seller's products", async () => {
    db.orderItem.findMany.mockResolvedValue([
      line({ productId: 1, order: { id: 7, status: "delivered" } }),
      line({ productId: 2, product: { name: "Pan" }, order: { id: 7, status: "delivered" } }),
    ]);

    const result = await getSellerSalesService("s", {});

    expect(result.data.ordersCount).toBe(1);
    expect(result.data.ordersByStatus.delivered).toBe(1);
  });

  it("groups orders by status, including the ones that are not revenue", async () => {
    db.orderItem.findMany.mockResolvedValue([
      line({ order: { id: 1, status: "pending" } }),
      line({ order: { id: 2, status: "pending" } }),
      line({ order: { id: 3, status: "cancelled" } }),
      line({ order: { id: 4, status: "shipped" } }),
    ]);

    const result = await getSellerSalesService("s", {});

    expect(result.data.ordersByStatus).toEqual({
      pending: 2,
      paid: 0,
      confirmed: 0,
      shipped: 1,
      delivered: 0,
      cancelled: 1,
    });
  });

  it("does not accumulate floating point errors (cent precision)", async () => {
    db.orderItem.findMany.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) =>
        line({ price: "0.10", quantity: 1, order: { id: i + 1, status: "delivered" } })
      )
    );

    const result = await getSellerSalesService("s", {});

    expect(result.data.total).toBe("1.00");
  });

  it("accepts Prisma Decimal-like prices", async () => {
    db.orderItem.findMany.mockResolvedValue([
      line({ price: { toString: () => "3.25" }, quantity: 4 }),
    ]);

    const result = await getSellerSalesService("s", {});

    expect(result.data.total).toBe("13.00");
  });

  it("ranks the top products by units sold and limits them to 5", async () => {
    const items = [1, 2, 3, 4, 5, 6].flatMap((id) =>
      line({
        productId: id,
        quantity: id, // product 6 sells the most
        price: "1.00",
        product: { name: `P${id}` },
        order: { id: 1000 + id, status: "delivered" },
      })
    );
    db.orderItem.findMany.mockResolvedValue(items);

    const result = await getSellerSalesService("s", {});

    expect(result.data.topProducts.map((p: any) => p.productId)).toEqual([6, 5, 4, 3, 2]);
    expect(result.data.topProducts[0]).toEqual({
      productId: 6,
      name: "P6",
      units: 6,
      revenue: "6.00",
    });
  });

  it("merges the lines of one product across orders and breaks ties by revenue", async () => {
    db.orderItem.findMany.mockResolvedValue([
      line({ productId: 1, quantity: 2, price: "1.00", product: { name: "Barato" }, order: { id: 1, status: "delivered" } }),
      line({ productId: 1, quantity: 1, price: "1.00", product: { name: "Barato" }, order: { id: 2, status: "delivered" } }),
      line({ productId: 2, quantity: 3, price: "9.00", product: { name: "Caro" }, order: { id: 3, status: "delivered" } }),
    ]);

    const result = await getSellerSalesService("s", {});

    expect(result.data.topProducts).toEqual([
      { productId: 2, name: "Caro", units: 3, revenue: "27.00" },
      { productId: 1, name: "Barato", units: 3, revenue: "3.00" },
    ]);
  });

  it("sends the product photo with each top product", async () => {
    db.orderItem.findMany.mockResolvedValue([
      line({ productId: 1, quantity: 2, price: "1.00", product: { name: "Papa", image: "https://example.com/papa.jpg" }, order: { id: 1, status: "delivered" } }),
    ]);

    const result = await getSellerSalesService("s", {});

    expect(result.data.topProducts).toEqual([
      { productId: 1, name: "Papa", image: "https://example.com/papa.jpg", units: 2, revenue: "2.00" },
    ]);
    expect(db.orderItem.findMany.mock.calls[0][0].select.product).toEqual({ select: { name: true, image: true } });
  });

  it("leaves non-revenue orders out of the top products", async () => {
    db.orderItem.findMany.mockResolvedValue([
      line({ productId: 1, order: { id: 1, status: "cancelled" } }),
    ]);

    const result = await getSellerSalesService("s", {});

    expect(result.data.topProducts).toEqual([]);
  });

  it("returns ok=false when the database fails", async () => {
    db.orderItem.findMany.mockRejectedValue(new Error("boom"));

    const result = await getSellerSalesService("s", {});

    expect(result.ok).toBe(false);
  });
});

describe("SalesQuerySchema", () => {
  it("accepts no filters", () => {
    expect(SalesQuerySchema.safeParse({}).success).toBe(true);
  });

  it("accepts plain dates and ISO datetimes", () => {
    expect(SalesQuerySchema.safeParse({ from: "2026-01-01", to: "2026-01-31" }).success).toBe(true);
    expect(
      SalesQuerySchema.safeParse({ from: "2026-01-01T04:00:00.000Z", to: "2026-01-31T03:59:59.999Z" }).success
    ).toBe(true);
  });

  it("rejects values that are not dates", () => {
    expect(SalesQuerySchema.safeParse({ from: "yesterday" }).success).toBe(false);
    expect(SalesQuerySchema.safeParse({ to: "2026-13-45" }).success).toBe(false);
  });
});

describe("GET /seller/sales controller", () => {
  const service = vi.fn();
  let app: express.Express;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock("../modules/sellers/sellers.service", () => ({
      createSellerService: vi.fn(),
      deleteMySellerService: vi.fn(),
      getMySellerService: vi.fn(),
      listSellersService: vi.fn(),
      updateMySellerService: vi.fn(),
      updateSellerStatusService: vi.fn(),
      getSellerSalesService: service,
    }));
    const { getSellerSales } = await import("../modules/sellers/sellers.controller");
    app = express();
    app.get("/sales", (req, _res, next) => {
      req.user = { sub: "u1", sellerId: "seller-9" };
      next();
    }, getSellerSales);
    service.mockReset();
  });

  it("passes the seller of the session and the parsed range to the service", async () => {
    service.mockResolvedValue({ ok: true, message: "Sales summary", data: { total: "0.00" } });

    const res = await request(app).get("/sales?from=2026-01-01&to=2026-01-31");

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ total: "0.00" });
    const [sellerId, range] = service.mock.calls[0];
    expect(sellerId).toBe("seller-9");
    expect(range.from).toEqual(new Date("2026-01-01T00:00:00.000Z"));
    // a plain end date includes the whole day
    expect(range.to).toEqual(new Date("2026-01-31T23:59:59.999Z"));
  });

  it("uses datetimes as they come", async () => {
    service.mockResolvedValue({ ok: true, message: "ok", data: {} });

    await request(app).get("/sales?from=2026-01-01T04:00:00.000Z&to=2026-02-01T03:59:59.999Z");

    const range = service.mock.calls[0][1];
    expect(range.from).toEqual(new Date("2026-01-01T04:00:00.000Z"));
    expect(range.to).toEqual(new Date("2026-02-01T03:59:59.999Z"));
  });

  it("answers 400 for an invalid date", async () => {
    const res = await request(app).get("/sales?from=nope");

    expect(res.status).toBe(400);
    expect(service).not.toHaveBeenCalled();
  });

  it("answers 400 when the range is reversed", async () => {
    const res = await request(app).get("/sales?from=2026-02-01&to=2026-01-01");

    expect(res.status).toBe(400);
    expect(service).not.toHaveBeenCalled();
  });

  it("answers 500 when the service fails", async () => {
    service.mockResolvedValue({ ok: false, message: "Error fetching sales" });

    const res = await request(app).get("/sales");

    expect(res.status).toBe(500);
  });
});

describe("sales series and comparison", () => {
  const D = (iso: string) => new Date(iso);

  it("picks the bucket from the range length: day up to 31 days, week up to 120, month beyond", () => {
    const end = D("2026-12-31T23:59:59.999Z");
    const startFor = (days: number) => new Date(end.getTime() - days * 86_400_000 + 1);
    expect(bucketForRange(startFor(7), end)).toBe("day");
    expect(bucketForRange(startFor(31), end)).toBe("day");
    expect(bucketForRange(startFor(32), end)).toBe("week");
    expect(bucketForRange(startFor(90), end)).toBe("week");
    expect(bucketForRange(startFor(120), end)).toBe("week");
    expect(bucketForRange(startFor(121), end)).toBe("month");
  });

  it("previous range has the same duration and ends right before the range", () => {
    const p = previousRange(D("2026-03-01T00:00:00.000Z"), D("2026-03-31T23:59:59.999Z"));
    expect(p.to).toEqual(D("2026-02-28T23:59:59.999Z"));
    expect(p.from).toEqual(D("2026-01-29T00:00:00.000Z"));
  });

  it("previous range crosses a year and a leap day", () => {
    const y = previousRange(D("2027-01-01T00:00:00.000Z"), D("2027-01-07T23:59:59.999Z"));
    expect(y.from).toEqual(D("2026-12-25T00:00:00.000Z"));
    expect(y.to).toEqual(D("2026-12-31T23:59:59.999Z"));
    const leap = previousRange(D("2028-03-01T00:00:00.000Z"), D("2028-03-07T23:59:59.999Z"));
    expect(leap.to).toEqual(D("2028-02-29T23:59:59.999Z"));
    expect(leap.from).toEqual(D("2028-02-23T00:00:00.000Z"));
  });

  it("returns the series from the database and computes the previous period", async () => {
    db.orderItem.findMany.mockResolvedValueOnce([line({ order: { id: 1, status: "delivered", createdAt: D("2026-03-05T12:00:00Z") } })]);
    db.orderItem.findMany.mockResolvedValueOnce([
      line({ quantity: 1, order: { id: 2, status: "paid", createdAt: D("2026-02-05T12:00:00Z") } }),
    ]);
    db.$queryRaw.mockResolvedValue([
      { start: "2026-03-01", total: "0", orders: 0 },
      { start: "2026-03-05", total: "21.00", orders: 1 },
    ]);

    const result = await getSellerSalesService("s", {
      from: D("2026-03-01T04:00:00Z"),
      to: D("2026-04-10T03:59:59.999Z"),
    });

    expect(result.data.series).toEqual({
      bucket: "week",
      points: [
        { start: "2026-03-01", total: "0.00", orders: 0 },
        { start: "2026-03-05", total: "21.00", orders: 1 },
      ],
    });
    expect(result.data.previous).toEqual({ total: "10.50", ordersCount: 1, unitsSold: 1 });
    expect(db.orderItem.findMany).toHaveBeenCalledTimes(2);
    const prevWhere = db.orderItem.findMany.mock.calls[1][0].where;
    expect(prevWhere.order.createdAt.lte).toEqual(D("2026-03-01T03:59:59.999Z"));
  });

  it("has no comparison without a full range", async () => {
    db.orderItem.findMany.mockResolvedValue([]);
    db.$queryRaw.mockResolvedValue([]);

    const open = await getSellerSalesService("s", {});
    const half = await getSellerSalesService("s", { from: D("2026-03-01T00:00:00Z") });

    expect(open.data.previous).toBeNull();
    expect(half.data.previous).toBeNull();
    expect(db.orderItem.findMany).toHaveBeenCalledTimes(2);
  });

  it("starts the all-time series at the first sale and groups by month", async () => {
    db.orderItem.findMany.mockResolvedValue([
      line({ order: { id: 1, status: "delivered", createdAt: D("2025-01-10T12:00:00Z") } }),
      line({ order: { id: 2, status: "delivered", createdAt: D("2025-06-10T12:00:00Z") } }),
    ]);
    db.$queryRaw.mockResolvedValue([]);

    const result = await getSellerSalesService("s", {});

    expect(result.data.series.bucket).toBe("month");
    const values = db.$queryRaw.mock.calls[0].slice(1);
    expect(values).toContainEqual(D("2025-01-10T12:00:00Z"));
  });

  it("groups in La Paz by default and in the requested zone otherwise", async () => {
    db.orderItem.findMany.mockResolvedValue([]);
    db.$queryRaw.mockResolvedValue([]);
    const range = { from: D("2026-03-01T00:00:00Z"), to: D("2026-03-07T23:59:59.999Z") };

    await getSellerSalesService("s", range);
    await getSellerSalesService("s", { ...range, tz: "America/Lima" });

    expect(db.$queryRaw.mock.calls[0].slice(1)).toContain("America/La_Paz");
    expect(db.$queryRaw.mock.calls[1].slice(1)).toContain("America/Lima");
    expect(db.$queryRaw.mock.calls[0].slice(1)).toContain("day");
  });

  it("returns ok=false when the series query fails", async () => {
    db.orderItem.findMany.mockResolvedValue([]);
    db.$queryRaw.mockRejectedValue(new Error("boom"));

    const result = await getSellerSalesService("s", { from: D("2026-03-01T00:00:00Z"), to: D("2026-03-07T00:00:00Z") });

    expect(result.ok).toBe(false);
  });

  it("validates the time zone", () => {
    expect(SalesQuerySchema.safeParse({ tz: "America/La_Paz" }).success).toBe(true);
    expect(SalesQuerySchema.safeParse({ tz: "Nowhere/City" }).success).toBe(false);
    expect(SalesQuerySchema.safeParse({ tz: "x; DROP TABLE" }).success).toBe(false);
  });
});
