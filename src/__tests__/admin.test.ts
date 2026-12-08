import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../config/prisma", () => {
  const db: any = {
    user: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn() },
    product: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn() },
    review: { findUnique: vi.fn(), delete: vi.fn() },
    adminAction: { create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  return { default: db, prisma: { $connect: vi.fn() } };
});
const tokens = vi.hoisted(() => ({
  markSuspended: vi.fn(),
  clearSuspended: vi.fn(),
  isSuspended: vi.fn(),
  revokeUserSessions: vi.fn(),
  issueRefreshToken: vi.fn(),
  rotateRefreshToken: vi.fn(),
  revokeRefreshToken: vi.fn(),
}));
vi.mock("../tools/refreshToken.tool", () => tokens);
const notify = vi.hoisted(() => ({ notifyUser: vi.fn() }));
vi.mock("../tools/notify.tool", () => notify);
vi.mock("../tools/crypto.tool", () => ({ securePass: vi.fn(), validatePassHash: vi.fn() }));

import prisma from "../config/prisma";
import { generateAccessToken } from "../tools/jwt.tool";
import { validatePassHash } from "../tools/crypto.tool";
import adminRouter from "../modules/admin/admin.routes";
import { loginService, refreshService } from "../modules/auth/auth.service";
import { validateSesionUser } from "../middleware/userSesion.middleware";

const db = prisma as any;
const app = express();
app.use(express.json());
app.use("/admin", adminRouter);
app.get("/private", validateSesionUser, (_req, res) => res.send({ ok: true }));

const ADMIN = "11111111-1111-4111-8111-111111111111";
const TARGET = "22222222-2222-4222-8222-222222222222";
const bearer = (sub: string) => ({
  Authorization: `Bearer ${generateAccessToken({ sub, email: "a@b.c", name: "A", role: "admin", sellerId: null })}`,
});

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (ops: Promise<unknown>[]) => Promise.all(ops));
  tokens.isSuspended.mockResolvedValue(false);
  db.user.findUnique.mockImplementation(async ({ where }: any) =>
    where.id === ADMIN ? { role: "admin", status: "active" } : null
  );
});

describe("permissions", () => {
  const routes: [string, string][] = [
    ["get", "/admin/users"],
    ["get", `/admin/users/${TARGET}`],
    ["patch", `/admin/users/${TARGET}/status`],
    ["get", "/admin/products"],
    ["patch", "/admin/products/1/visibility"],
    ["delete", "/admin/reviews/1"],
    ["get", "/admin/audit"],
  ];

  it.each(routes)("%s %s answers 403 to a regular user", async (method, path) => {
    db.user.findUnique.mockResolvedValue({ role: "user", status: "active" });
    const res = await (request(app) as any)[method](path).set(bearer(TARGET)).send({});
    expect(res.status).toBe(403);
    expect(db.adminAction.create).not.toHaveBeenCalled();
  });

  it.each(routes)("%s %s answers 401 without a token", async (method, path) => {
    const res = await (request(app) as any)[method](path).send({});
    expect(res.status).toBe(401);
  });

  it("a suspended admin is refused too", async () => {
    db.user.findUnique.mockResolvedValue({ role: "admin", status: "suspended" });
    const res = await request(app).get("/admin/users").set(bearer(ADMIN));
    expect(res.status).toBe(403);
  });
});

describe("users", () => {
  it("lists with search, role and status filters, 20 per page", async () => {
    db.user.findMany.mockResolvedValue([{ id: TARGET }]);
    db.user.count.mockResolvedValue(41);

    const res = await request(app).get("/admin/users?q=ana&role=user&status=suspended&page=3").set(bearer(ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ items: [{ id: TARGET }], page: 3, pageSize: 20, total: 41 });
    const args = db.user.findMany.mock.calls[0][0];
    expect(args.where.role).toBe("user");
    expect(args.where.status).toBe("suspended");
    expect(args.where.OR).toHaveLength(3);
    expect(args.skip).toBe(40);
    expect(args.take).toBe(20);
    expect(args.select.password).toBeUndefined();
  });

  it("rejects a bad filter with 400", async () => {
    const res = await request(app).get("/admin/users?role=boss").set(bearer(ADMIN));
    expect(res.status).toBe(400);
  });

  it("shows the detail with the counts", async () => {
    db.user.findUnique
      .mockResolvedValueOnce({ role: "admin", status: "active" })
      .mockResolvedValueOnce({ id: TARGET, email: "x@y.z", seller: null, _count: { orders: 4, reviews: 2 } });

    const res = await request(app).get(`/admin/users/${TARGET}`).set(bearer(ADMIN));

    expect(res.body.data).toMatchObject({ id: TARGET, ordersCount: 4, reviewsCount: 2 });
    expect(res.body.data._count).toBeUndefined();
  });

  describe("suspend / reactivate", () => {
    const asTarget = (over: object) =>
      db.user.findUnique.mockImplementation(async ({ where }: any) =>
        where.id === ADMIN ? { role: "admin", status: "active" } : { id: TARGET, role: "user", status: "active", ...over }
      );
    const patch = (id: string, body: object) =>
      request(app).patch(`/admin/users/${id}/status`).set(bearer(ADMIN)).send(body);

    it("suspends, logs it, and closes the open sessions", async () => {
      asTarget({});
      db.user.update.mockResolvedValue({ id: TARGET, status: "suspended" });

      const res = await patch(TARGET, { status: "suspended", reason: "Estafas" });

      expect(res.status).toBe(200);
      expect(db.user.update.mock.calls[0][0].data).toEqual({ status: "suspended", suspendedReason: "Estafas" });
      expect(db.adminAction.create.mock.calls[0][0].data).toEqual({
        adminId: ADMIN, action: "user:suspend", targetType: "user", targetId: TARGET, reason: "Estafas",
      });
      expect(db.$transaction).toHaveBeenCalledTimes(1);
      expect(tokens.markSuspended).toHaveBeenCalledWith(TARGET);
      expect(tokens.revokeUserSessions).toHaveBeenCalledWith(TARGET);
    });

    it("reactivates and clears the reason", async () => {
      asTarget({ status: "suspended" });
      db.user.update.mockResolvedValue({ id: TARGET, status: "active" });

      const res = await patch(TARGET, { status: "active", reason: "Error nuestro" });

      expect(res.status).toBe(200);
      expect(db.user.update.mock.calls[0][0].data).toEqual({ status: "active", suspendedReason: null });
      expect(db.adminAction.create.mock.calls[0][0].data.action).toBe("user:reactivate");
      expect(tokens.clearSuspended).toHaveBeenCalledWith(TARGET);
      expect(tokens.revokeUserSessions).not.toHaveBeenCalled();
    });

    it("requires a reason", async () => {
      expect((await patch(TARGET, { status: "suspended" })).status).toBe(400);
      expect((await patch(TARGET, { status: "suspended", reason: "  " })).status).toBe(400);
      expect(db.adminAction.create).not.toHaveBeenCalled();
    });

    it("an admin cannot suspend themselves", async () => {
      const res = await patch(ADMIN, { status: "suspended", reason: "x" });
      expect(res.status).toBe(409);
      expect(db.user.update).not.toHaveBeenCalled();
    });

    it("nor the last active admin", async () => {
      asTarget({ role: "admin" });
      db.user.count.mockResolvedValue(0);
      const res = await patch(TARGET, { status: "suspended", reason: "x" });
      expect(res.status).toBe(409);
      expect(res.body.message).toContain("last active admin");
      expect(db.adminAction.create).not.toHaveBeenCalled();
    });

    it("another admin can be suspended when there are more active admins", async () => {
      asTarget({ role: "admin" });
      db.user.count.mockResolvedValue(1);
      db.user.update.mockResolvedValue({ id: TARGET });
      expect((await patch(TARGET, { status: "suspended", reason: "x" })).status).toBe(200);
    });

    it("answers 409 when nothing changes and 404 for an unknown user", async () => {
      asTarget({ status: "suspended" });
      expect((await patch(TARGET, { status: "suspended", reason: "x" })).status).toBe(409);

      db.user.findUnique.mockImplementation(async ({ where }: any) =>
        where.id === ADMIN ? { role: "admin", status: "active" } : null
      );
      expect((await patch(TARGET, { status: "suspended", reason: "x" })).status).toBe(404);
    });
  });
});

describe("suspended accounts cannot get in", () => {
  it("login answers 403 even with the right password", async () => {
    db.user.findUnique.mockResolvedValue({ id: TARGET, email: "a@b.c", password: "h", status: "suspended" });
    (validatePassHash as any).mockResolvedValue(true);

    const result = await loginService({ email: "a@b.c", password: "x" } as any);

    expect(result).toMatchObject({ ok: false, status: 403, message: "Account suspended" });
    expect(tokens.issueRefreshToken).not.toHaveBeenCalled();
  });

  it("refresh is refused and the rotated token is revoked", async () => {
    tokens.rotateRefreshToken.mockResolvedValue({ ok: true, userId: TARGET, token: "new" });
    db.user.findUnique.mockResolvedValue({ id: TARGET, status: "suspended" });

    const result = await refreshService("old");

    expect(result).toMatchObject({ ok: false, status: 401 });
    expect(tokens.revokeRefreshToken).toHaveBeenCalledWith("new");
  });

  it("an access token already issued stops working", async () => {
    tokens.isSuspended.mockResolvedValue(true);
    const res = await request(app).get("/private").set(bearer(TARGET));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe("Account suspended");
  });

  it("the session middleware lets everyone else through, even if Redis is down", async () => {
    expect((await request(app).get("/private").set(bearer(TARGET))).status).toBe(200);
    tokens.isSuspended.mockRejectedValue(new Error("redis down"));
    expect((await request(app).get("/private").set(bearer(TARGET))).status).toBe(200);
  });
});

describe("products", () => {
  const visibility = (id: string, body: object) =>
    request(app).patch(`/admin/products/${id}/visibility`).set(bearer(ADMIN)).send(body);

  it("lists every product with the filters", async () => {
    db.product.findMany.mockResolvedValue([{ id: 1 }]);
    db.product.count.mockResolvedValue(1);

    const res = await request(app)
      .get(`/admin/products?q=tom&sellerId=${TARGET}&category=verduras&hidden=true`)
      .set(bearer(ADMIN));

    expect(res.status).toBe(200);
    expect(db.product.findMany.mock.calls[0][0].where).toEqual({
      name: { contains: "tom", mode: "insensitive" },
      sellerId: TARGET,
      category: "verduras",
      hidden: true,
    });
  });

  it("hides a product, logs it and tells the seller why", async () => {
    db.product.findUnique.mockResolvedValue({ id: 5, name: "Tomate", hidden: false, seller: { userId: "seller-user" } });
    db.product.update.mockResolvedValue({ id: 5, hidden: true });

    const res = await visibility("5", { hidden: true, reason: "Foto inapropiada" });

    expect(res.status).toBe(200);
    expect(db.product.update.mock.calls[0][0].data).toEqual({ hidden: true, hiddenReason: "Foto inapropiada" });
    expect(db.adminAction.create.mock.calls[0][0].data).toEqual({
      adminId: ADMIN, action: "product:hide", targetType: "product", targetId: "5", reason: "Foto inapropiada",
    });
    expect(notify.notifyUser).toHaveBeenCalledWith("seller-user", "product:hidden", {
      productId: 5, name: "Tomate", reason: "Foto inapropiada",
    });
  });

  it("shows it again and clears the reason", async () => {
    db.product.findUnique.mockResolvedValue({ id: 5, name: "Tomate", hidden: true, seller: { userId: "seller-user" } });
    db.product.update.mockResolvedValue({ id: 5, hidden: false });

    const res = await visibility("5", { hidden: false, reason: "Era un error" });

    expect(res.status).toBe(200);
    expect(db.product.update.mock.calls[0][0].data).toEqual({ hidden: false, hiddenReason: null });
    expect(db.adminAction.create.mock.calls[0][0].data.action).toBe("product:show");
    expect(notify.notifyUser.mock.calls[0][1]).toBe("product:shown");
  });

  it("validates id and reason, and answers 404 and 409", async () => {
    expect((await visibility("abc", { hidden: true, reason: "x" })).status).toBe(400);
    expect((await visibility("5", { hidden: true })).status).toBe(400);

    db.product.findUnique.mockResolvedValue(null);
    expect((await visibility("5", { hidden: true, reason: "x" })).status).toBe(404);

    db.product.findUnique.mockResolvedValue({ id: 5, name: "T", hidden: true, seller: null });
    expect((await visibility("5", { hidden: true, reason: "x" })).status).toBe(409);
    expect(db.adminAction.create).not.toHaveBeenCalled();
  });
});

describe("reviews and audit", () => {
  it("deletes a review and logs the reason", async () => {
    db.review.findUnique.mockResolvedValue({ id: 9, productId: 5 });
    db.review.delete.mockResolvedValue({});

    const res = await request(app).delete("/admin/reviews/9").set(bearer(ADMIN)).send({ reason: "Lenguaje abusivo" });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ id: 9, productId: 5 });
    expect(db.review.delete).toHaveBeenCalledWith({ where: { id: 9 } });
    expect(db.adminAction.create.mock.calls[0][0].data).toEqual({
      adminId: ADMIN, action: "review:delete", targetType: "review", targetId: "9", reason: "Lenguaje abusivo",
    });
  });

  it("needs a reason and an existing review", async () => {
    expect((await request(app).delete("/admin/reviews/9").set(bearer(ADMIN)).send({})).status).toBe(400);
    db.review.findUnique.mockResolvedValue(null);
    expect((await request(app).delete("/admin/reviews/9").set(bearer(ADMIN)).send({ reason: "x" })).status).toBe(404);
  });

  it("lists the audit log newest first with who did it", async () => {
    db.adminAction.findMany.mockResolvedValue([
      { id: 2, adminId: ADMIN, action: "product:hide", targetType: "product", targetId: "5", reason: "x", createdAt: new Date() },
    ]);
    db.adminAction.count.mockResolvedValue(21);
    db.user.findMany.mockResolvedValue([{ id: ADMIN, firstName: "Ana", lastName: "Admin", email: "ana@x.com" }]);

    const res = await request(app).get("/admin/audit?page=2").set(bearer(ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.items[0].admin).toEqual({ name: "Ana Admin", email: "ana@x.com" });
    expect(res.body.data).toMatchObject({ page: 2, pageSize: 20, total: 21 });
    const args = db.adminAction.findMany.mock.calls[0][0];
    expect(args.skip).toBe(20);
    expect(args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });
});
