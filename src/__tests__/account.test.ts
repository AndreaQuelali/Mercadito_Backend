import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../config/prisma", () => {
  const db: any = {
    user: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    order: { count: vi.fn(), updateMany: vi.fn() },
    product: { count: vi.fn() },
    seller: { findUnique: vi.fn(), updateMany: vi.fn() },
    cart: { deleteMany: vi.fn() },
    cartItem: { deleteMany: vi.fn() },
    notification: { deleteMany: vi.fn() },
    upload: { findMany: vi.fn(), deleteMany: vi.fn() },
  };
  db.$transaction = vi.fn(async (fn: any) => fn(db));
  return { default: db, prisma: { $connect: vi.fn() } };
});
vi.mock("../tools/crypto.tool", () => ({ securePass: vi.fn(), validatePassHash: vi.fn() }));
vi.mock("../tools/mailQueue.tool", () => ({ enqueueMail: vi.fn(), mailQueue: {}, initMailWorker: vi.fn() }));
vi.mock("../tools/refreshToken.tool", () => ({
  issueRefreshToken: vi.fn(),
  rotateRefreshToken: vi.fn(),
  revokeRefreshToken: vi.fn(),
  revokeUserSessions: vi.fn(),
}));
vi.mock("../tools/passwordReset.tool", () => ({
  createResetToken: vi.fn(),
  deleteResetToken: vi.fn(),
  getUserIdByResetToken: vi.fn(),
}));
vi.mock("../modules/users/account/passwordAttempts", () => ({
  lockedForSeconds: vi.fn(),
  registerFailedAttempt: vi.fn(),
  clearAttempts: vi.fn(),
}));
const storage = { put: vi.fn(), delete: vi.fn() };
vi.mock("../modules/uploads/storage", () => ({ getStorage: () => storage }));

import crypto from "crypto";
import prisma from "../config/prisma";
import { securePass, validatePassHash } from "../tools/crypto.tool";
import { enqueueMail } from "../tools/mailQueue.tool";
import { revokeUserSessions } from "../tools/refreshToken.tool";
import { clearAttempts, lockedForSeconds, registerFailedAttempt } from "../modules/users/account/passwordAttempts";
import {
  changePasswordService,
  confirmEmailChangeService,
  deleteAccountService,
  requestEmailChangeService,
  updateMyProfileService,
} from "../modules/users/account/account.service";
import userRouter from "../modules/users/users.routes";
import authRouter from "../modules/auth/auth.routes";
import { generateAccessToken } from "../tools/jwt.tool";

const db = prisma as any;
const user = { id: "u1", email: "ana@example.com", firstName: "Ana", lastName: "Perez", role: "user", password: "hash", deletedAt: null };
const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (fn: any) => fn(db));
  (lockedForSeconds as any).mockResolvedValue(0);
  (validatePassHash as any).mockResolvedValue(true);
  (securePass as any).mockResolvedValue("new-hash");
  db.user.findUnique.mockResolvedValue(user);
  db.upload.findMany.mockResolvedValue([]);
});

describe("updateMyProfileService", () => {
  it("updates only the sent fields and returns a fresh token with the new name", async () => {
    db.user.update.mockResolvedValue({ id: "u1", firstName: "Anita" });
    db.user.findUnique.mockResolvedValue({ ...user, firstName: "Anita", seller: null });

    const result = await updateMyProfileService("u1", { firstName: "Anita" });

    expect(result.ok).toBe(true);
    expect(db.user.update.mock.calls[0][0].where).toEqual({ id: "u1" });
    expect(db.user.update.mock.calls[0][0].data).toEqual({ firstName: "Anita" });
    expect(db.user.update.mock.calls[0][0].select.password).toBeUndefined();
    expect(typeof (result.data as any).token).toBe("string");
  });
});

describe("changePasswordService", () => {
  const input = { currentPassword: "Old#1234", newPassword: "New#12345", refreshToken: "r".repeat(20) };

  it("answers 403 and counts the attempt when the current password is wrong", async () => {
    (validatePassHash as any).mockResolvedValue(false);

    const result = await changePasswordService("u1", input);

    expect(result.status).toBe(403);
    expect(registerFailedAttempt).toHaveBeenCalledWith("u1");
    expect(db.user.update).not.toHaveBeenCalled();
    expect(revokeUserSessions).not.toHaveBeenCalled();
  });

  it("answers 429 with Retry-After data once the user is locked", async () => {
    (lockedForSeconds as any).mockResolvedValue(600);

    const result = await changePasswordService("u1", input);

    expect(result.status).toBe(429);
    expect(result.retryAfter).toBe(600);
    expect(validatePassHash).not.toHaveBeenCalled();
  });

  it("saves the new hash and closes every session but this device's", async () => {
    db.user.update.mockResolvedValue({});

    const result = await changePasswordService("u1", input);

    expect(result.ok).toBe(true);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "u1" }, data: { password: "new-hash" } });
    expect(revokeUserSessions).toHaveBeenCalledWith("u1", input.refreshToken);
    expect(clearAttempts).toHaveBeenCalledWith("u1");
  });

  it("refuses a new password equal to the current one", async () => {
    const result = await changePasswordService("u1", { currentPassword: "Same#1234", newPassword: "Same#1234" });
    expect(result.status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });
});

describe("email change", () => {
  it("needs the right password", async () => {
    (validatePassHash as any).mockResolvedValue(false);
    const result = await requestEmailChangeService("u1", { newEmail: "new@example.com", password: "x" });
    expect(result.status).toBe(403);
    expect(enqueueMail).not.toHaveBeenCalled();
  });

  it("refuses an email another account uses", async () => {
    db.user.findUnique.mockImplementation(async ({ where }: any) => (where.id ? user : { id: "other" }));
    const result = await requestEmailChangeService("u1", { newEmail: "taken@example.com", password: "x" });
    expect(result.status).toBe(409);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("stores only the hash of the token, keeps the current email and mails the new address", async () => {
    db.user.findUnique.mockImplementation(async ({ where }: any) => (where.id ? user : null));
    db.user.update.mockResolvedValue({});

    const result = await requestEmailChangeService("u1", { newEmail: "new@example.com", password: "x" });

    expect(result.ok).toBe(true);
    const data = db.user.update.mock.calls[0][0].data;
    expect(data.email).toBeUndefined();
    expect(data.pendingEmail).toBe("new@example.com");
    expect(data.emailChangeExpiresAt.getTime()).toBeGreaterThan(Date.now());
    const mail = (enqueueMail as any).mock.calls[0][0];
    expect(mail.to).toBe("new@example.com");
    const token = /token=([a-f0-9]+)/.exec(mail.text)![1];
    expect(data.emailChangeTokenHash).toBe(sha(token));
    expect(data.emailChangeTokenHash).not.toContain(token);
  });

  it("activates the new email with a valid link and clears the token (single use)", async () => {
    db.user.findFirst.mockResolvedValueOnce({
      ...user,
      pendingEmail: "new@example.com",
      emailChangeExpiresAt: new Date(Date.now() + 60_000),
    });
    db.user.findFirst.mockResolvedValueOnce(null);
    db.user.update.mockResolvedValue({ id: "u1", email: "new@example.com" });
    db.user.findUnique.mockResolvedValue({ ...user, email: "new@example.com", seller: null });

    const result = await confirmEmailChangeService("u1", "abc".repeat(10));

    expect(result.ok).toBe(true);
    expect(db.user.findFirst.mock.calls[0][0].where).toEqual({ id: "u1", emailChangeTokenHash: sha("abc".repeat(10)) });
    expect(db.user.update.mock.calls[0][0].data).toEqual({
      email: "new@example.com",
      pendingEmail: null,
      emailChangeTokenHash: null,
      emailChangeExpiresAt: null,
    });
  });

  it("rejects an expired or unknown link", async () => {
    db.user.findFirst.mockResolvedValueOnce({ ...user, pendingEmail: "n@e.com", emailChangeExpiresAt: new Date(Date.now() - 1000) });
    expect((await confirmEmailChangeService("u1", "t".repeat(12))).status).toBe(400);
    db.user.findFirst.mockResolvedValueOnce(null);
    expect((await confirmEmailChangeService("u1", "t".repeat(12))).status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });
});

describe("deleteAccountService", () => {
  beforeEach(() => {
    db.seller.findUnique.mockResolvedValue(null);
    db.user.update.mockResolvedValue({});
  });

  it("anonymizes the user and their orders, drops personal rows and closes the sessions", async () => {
    db.upload.findMany.mockResolvedValue([{ key: "a.webp" }]);

    const result = await deleteAccountService("u1", "x");

    expect(result).toMatchObject({ ok: true });
    const data = db.user.update.mock.calls[0][0].data;
    expect(data.firstName).toBe("Usuario eliminado");
    expect(data.email).toBe("deleted-u1@deleted.invalid");
    expect(data).toMatchObject({ phoneNumber: "", phoneCountryCode: "", country: "", city: "", password: "new-hash" });
    expect(data.deletedAt).toBeInstanceOf(Date);
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
      data: { address: null, addressRef: null, contactPhone: "", note: null },
    });
    expect(db.notification.deleteMany).toHaveBeenCalledWith({ where: { userId: "u1" } });
    expect(db.cart.deleteMany).toHaveBeenCalled();
    expect(db.upload.deleteMany).toHaveBeenCalledWith({ where: { userId: "u1" } });
    expect(revokeUserSessions).toHaveBeenCalledWith("u1");
    expect(storage.delete).toHaveBeenCalledWith("a.webp");
    expect(storage.delete).toHaveBeenCalledWith("a_thumb.webp");
  });

  it("needs the right password", async () => {
    (validatePassHash as any).mockResolvedValue(false);
    const result = await deleteAccountService("u1", "x");
    expect(result.status).toBe(403);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("blocks a seller with pending orders or products on sale and says what is missing", async () => {
    db.seller.findUnique.mockResolvedValue({ id: "s1" });
    db.order.count.mockResolvedValue(2);
    db.product.count.mockResolvedValue(3);

    const result = await deleteAccountService("u1", "x");

    expect(result.status).toBe(400);
    expect(result.message).toMatch(/2 pending order/);
    expect(result.message).toMatch(/3 product/);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("lets a seller with nothing pending go and anonymizes the store", async () => {
    db.seller.findUnique.mockResolvedValue({ id: "s1" });
    db.order.count.mockResolvedValue(0);
    db.product.count.mockResolvedValue(0);

    const result = await deleteAccountService("u1", "x");

    expect(result.ok).toBe(true);
    expect(db.seller.updateMany.mock.calls[0][0].data).toMatchObject({ businessName: "Puesto eliminado", status: "suspended", avatarUrl: null });
  });

  it("does not delete an admin", async () => {
    db.user.findUnique.mockResolvedValue({ ...user, role: "admin" });
    expect((await deleteAccountService("u1", "x")).status).toBe(400);
  });
});

describe("routes", () => {
  const app = express();
  app.use(express.json());
  app.use("/user", userRouter);
  app.use("/auth", authRouter);
  const token = generateAccessToken({ name: "Ana Perez", email: "ana@example.com", sub: "u1", role: "user" as any, sellerId: null });
  const auth = { Authorization: `Bearer ${token}` };

  it.each([
    ["patch", "/user/me"],
    ["post", "/user/me/email"],
    ["post", "/user/me/email/confirm"],
    ["delete", "/user/me"],
    ["post", "/auth/password/change"],
  ])("%s %s answers 401 without a session", async (method, path) => {
    const res = await (request(app) as any)[method](path).send({});
    expect(res.status).toBe(401);
  });

  it("rejects an invalid body with 400 and never reaches the database", async () => {
    expect((await request(app).patch("/user/me").set(auth).send({})).status).toBe(400);
    expect((await request(app).patch("/user/me").set(auth).send({ role: "admin" })).status).toBe(400);
    expect((await request(app).post("/auth/password/change").set(auth).send({ currentPassword: "a", newPassword: "weak" })).status).toBe(400);
    expect((await request(app).post("/user/me/email").set(auth).send({ newEmail: "no-email", password: "a" })).status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("answers 429 with the Retry-After header", async () => {
    (lockedForSeconds as any).mockResolvedValue(120);
    const res = await request(app).delete("/user/me").set(auth).send({ password: "x" });
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("120");
  });

  it("ignores any id or role in the profile body: it only edits the session's user", async () => {
    db.user.update.mockResolvedValue({ id: "u1" });
    db.user.findUnique.mockResolvedValue({ ...user, seller: null });
    const res = await request(app).patch("/user/me").set(auth).send({ city: "Sucre", id: "other", role: "admin" });
    expect(res.status).toBe(200);
    const call = db.user.update.mock.calls[0][0];
    expect(call.where).toEqual({ id: "u1" });
    expect(call.data).toEqual({ city: "Sucre" });
  });
});
