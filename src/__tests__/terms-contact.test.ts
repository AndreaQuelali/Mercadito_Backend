import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../config/prisma", () => {
  const db: any = { user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() } };
  return { default: db, prisma: { $connect: vi.fn() } };
});
vi.mock("../tools/crypto.tool", () => ({ securePass: vi.fn(), validatePassHash: vi.fn() }));
vi.mock("../tools/mailQueue.tool", () => ({ enqueueMail: vi.fn(), mailQueue: {}, initMailWorker: vi.fn() }));
vi.mock("../tools/passwordReset.tool", () => ({ createResetToken: vi.fn(), deleteResetToken: vi.fn(), getUserIdByResetToken: vi.fn() }));
vi.mock("../tools/refreshToken.tool", () => ({
  issueRefreshToken: vi.fn().mockResolvedValue("r"),
  rotateRefreshToken: vi.fn(),
  revokeRefreshToken: vi.fn(),
  revokeUserSessions: vi.fn(),
}));
vi.mock("../modules/search/searchRateLimit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("../modules/users/account/passwordAttempts", () => ({
  lockedForSeconds: vi.fn(),
  registerFailedAttempt: vi.fn(),
  clearAttempts: vi.fn(),
}));

import jwt from "jsonwebtoken";
import prisma from "../config/prisma";
import { securePass, validatePassHash } from "../tools/crypto.tool";
import { enqueueMail } from "../tools/mailQueue.tool";
import { checkRateLimit } from "../modules/search/searchRateLimit";
import { TERMS_VERSION } from "../config/terms";
import authRouter from "../modules/auth/auth.routes";
import userRouter from "../modules/users/users.routes";
import contactRouter from "../modules/contact/contact.routes";
import { loginService } from "../modules/auth/auth.service";
import { generateAccessToken } from "../tools/jwt.tool";

const db = prisma as any;
const app = express();
app.use(express.json());
app.use("/auth", authRouter);
app.use("/user", userRouter);
app.use("/contact", contactRouter);

const registerBody = {
  firstName: "Ana", lastName: "Quispe", email: "ana@example.com", password: "Secreto#123", acceptTerms: true,
};

beforeEach(() => {
  vi.resetAllMocks();
  (securePass as any).mockResolvedValue("hash");
  (checkRateLimit as any).mockResolvedValue({ allowed: true, retryAfter: 0 });
});

describe("registration needs the terms (SPEC 21)", () => {
  it.each([
    ["missing", { ...registerBody, acceptTerms: undefined }],
    ["false", { ...registerBody, acceptTerms: false }],
    ["the string 'true'", { ...registerBody, acceptTerms: "true" }],
  ])("answers 400 and creates nothing when acceptTerms is %s", async (_label, body) => {
    const res = await request(app).post("/auth/register").send(body);
    expect(res.status).toBe(400);
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("stores when and which version was accepted", async () => {
    db.user.findUnique.mockResolvedValue(null);
    db.user.create.mockResolvedValue({ id: "u1", email: "ana@example.com" });

    const res = await request(app).post("/auth/register").send(registerBody);

    expect(res.status).toBe(201);
    const data = db.user.create.mock.calls[0][0].data;
    expect(data.acceptedTermsVersion).toBe(TERMS_VERSION);
    expect(data.acceptedTermsAt).toBeInstanceOf(Date);
    expect(data.acceptTerms).toBeUndefined();
  });
});

describe("the access token says whether the current terms are accepted", () => {
  const user = (version: string | null) => ({
    id: "u1", email: "a@b.com", firstName: "Ana", lastName: "P", role: "user", password: "h", seller: null, acceptedTermsVersion: version,
  });
  const claim = (res: any) => (jwt.decode(res.data.token) as any).terms;

  it("true with the current version", async () => {
    db.user.findUnique.mockResolvedValue(user(TERMS_VERSION));
    (validatePassHash as any).mockResolvedValue(true);
    expect(claim(await loginService({ email: "a@b.com", password: "x" } as any))).toBe(true);
  });

  it("false for an old account or an old version", async () => {
    (validatePassHash as any).mockResolvedValue(true);
    db.user.findUnique.mockResolvedValue(user(null));
    expect(claim(await loginService({ email: "a@b.com", password: "x" } as any))).toBe(false);
    db.user.findUnique.mockResolvedValue(user("2020-01-01"));
    expect(claim(await loginService({ email: "a@b.com", password: "x" } as any))).toBe(false);
  });
});

describe("POST /user/me/terms", () => {
  const token = generateAccessToken({ name: "Ana P", email: "a@b.com", sub: "u1", role: "user" as any, sellerId: null, terms: false });
  const auth = { Authorization: `Bearer ${token}` };

  it("answers 401 without a session", async () => {
    expect((await request(app).post("/user/me/terms").send({ acceptTerms: true })).status).toBe(401);
  });

  it("refuses anything but true", async () => {
    expect((await request(app).post("/user/me/terms").set(auth).send({ acceptTerms: false })).status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("records the acceptance and returns a token that says so", async () => {
    db.user.update.mockResolvedValue({});
    db.user.findUnique.mockResolvedValue({
      id: "u1", email: "a@b.com", firstName: "Ana", lastName: "P", role: "user", seller: null, acceptedTermsVersion: TERMS_VERSION,
    });

    const res = await request(app).post("/user/me/terms").set(auth).send({ acceptTerms: true });

    expect(res.status).toBe(200);
    expect(db.user.update.mock.calls[0][0].where).toEqual({ id: "u1" });
    expect(db.user.update.mock.calls[0][0].data.acceptedTermsVersion).toBe(TERMS_VERSION);
    expect((jwt.decode(res.body.data.token) as any).terms).toBe(true);
  });
});

describe("POST /contact", () => {
  const body = { name: "Ana Quispe", email: "ana@example.com", subject: "No puedo subir mi foto", message: "Me sale un error al subir la foto." };

  it("mails the team as plain text with the visitor as reply-to and answers 204", async () => {
    const res = await request(app).post("/contact").send(body);

    expect(res.status).toBe(204);
    const [mail, opts] = (enqueueMail as any).mock.calls[0];
    expect(mail.subject).toBe("[Contacto] No puedo subir mi foto");
    expect(mail.replyTo).toBe("ana@example.com");
    expect(mail.text).toContain("Me sale un error al subir la foto.");
    expect(mail.html).toBeUndefined();
    // Not kept longer than needed
    expect(opts.removeOnComplete).toBe(true);
  });

  it("limits per IP and says when to come back", async () => {
    (checkRateLimit as any).mockResolvedValue({ allowed: false, retryAfter: 1800 });
    const res = await request(app).post("/contact").send(body);
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("1800");
    expect(enqueueMail).not.toHaveBeenCalled();
    expect((checkRateLimit as any).mock.calls[0][0]).toMatch(/^contact-rate:ip:/);
  });

  it.each([
    ["an invalid email", { ...body, email: "no-es-correo" }],
    ["a line break in the subject (header injection)", { ...body, subject: "Hola\r\nBcc: x@y.com" }],
    ["a line break in the name", { ...body, name: "Ana\nBcc: x@y.com" }],
    ["a message that is too short", { ...body, message: "hola" }],
    ["a huge message", { ...body, message: "x".repeat(3001) }],
    ["no body", {}],
  ])("answers 400 for %s", async (_label, payload) => {
    expect((await request(app).post("/contact").send(payload)).status).toBe(400);
    expect(enqueueMail).not.toHaveBeenCalled();
  });

  it("answers 500 when the mail queue is down, never a false 204", async () => {
    (enqueueMail as any).mockRejectedValue(new Error("redis down"));
    expect((await request(app).post("/contact").send(body)).status).toBe(500);
  });
});
