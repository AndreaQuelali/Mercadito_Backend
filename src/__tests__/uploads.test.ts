import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import sharp from "sharp";
import fs from "fs/promises";
import os from "os";
import path from "path";

vi.mock("../config/prisma", () => ({
  default: { upload: { create: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() } },
  prisma: { $connect: vi.fn() },
}));
const limiter = vi.hoisted(() => ({ checkRateLimit: vi.fn() }));
vi.mock("../modules/search/searchRateLimit", () => limiter);

import prisma from "../config/prisma";
import { ENV } from "../config/env.config";
import { InvalidImageError, MAX_SIDE, THUMB_SIDE, processImage } from "../modules/uploads/processImage";
import { LocalStorage } from "../modules/uploads/storage/local.storage";
import { S3Storage } from "../modules/uploads/storage/s3.storage";
import {
  checkUploadOwnership,
  cleanupOrphanUploads,
  createImageUpload,
  markUploadsAttached,
  thumbKeyOf,
} from "../modules/uploads/uploads.service";
import { ObjectStorage } from "../modules/uploads/storage";

const db = prisma as any;

const photo = (w = 800, h = 600, format: "jpeg" | "png" | "webp" = "jpeg") =>
  sharp({ create: { width: w, height: h, channels: 3, background: "#cc3300" } })[format]().toBuffer();

class MemoryStorage implements ObjectStorage {
  files = new Map<string, Buffer>();
  async put(key: string, body: Buffer) {
    this.files.set(key, body);
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

beforeEach(() => vi.resetAllMocks());

describe("processImage", () => {
  it("accepts JPG, PNG and WebP and always answers WebP", async () => {
    for (const format of ["jpeg", "png", "webp"] as const) {
      const { full, thumb } = await processImage(await photo(300, 200, format));
      expect((await sharp(full).metadata()).format).toBe("webp");
      expect((await sharp(thumb).metadata()).format).toBe("webp");
    }
  });

  it("resizes a big image to at most 1600 px and makes a 400 px thumbnail, never enlarging", async () => {
    const big = await processImage(await photo(3200, 2400));
    const meta = await sharp(big.full).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBe(MAX_SIDE);
    expect((await sharp(big.thumb).metadata()).width).toBe(THUMB_SIDE);

    const small = await processImage(await photo(200, 100));
    expect((await sharp(small.full).metadata()).width).toBe(200);
    expect((await sharp(small.thumb).metadata()).width).toBe(200);
  });

  it("rejects a file that is not a real image even with an image name (an .exe renamed to .jpg)", async () => {
    const fakeExe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(2000, 7)]);
    await expect(processImage(fakeExe)).rejects.toBeInstanceOf(InvalidImageError);
  });

  it("rejects a format that is not allowed (GIF), a truncated image and an empty file", async () => {
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).gif().toBuffer();
    await expect(processImage(gif)).rejects.toBeInstanceOf(InvalidImageError);

    const jpeg = await photo(400, 400);
    await expect(processImage(jpeg.subarray(0, 120))).rejects.toBeInstanceOf(InvalidImageError);
    await expect(processImage(Buffer.alloc(0))).rejects.toThrow(/empty/);
  });

  it("removes the location and device metadata", async () => {
    const withGps = await sharp(await photo())
      .withExif({
        IFD0: { Make: "TestPhone", Model: "X1" },
        IFD3: { GPSLatitudeRef: "S", GPSLatitude: "16/1 30/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "68/1 9/1 0/1" },
      })
      .jpeg()
      .toBuffer();
    expect((await sharp(withGps).metadata()).exif).toBeDefined(); // the input does carry it

    const { full, thumb } = await processImage(withGps);

    for (const out of [full, thumb]) {
      const meta = await sharp(out).metadata();
      expect(meta.exif).toBeUndefined();
      expect(out.includes(Buffer.from("TestPhone"))).toBe(false);
      expect(out.includes(Buffer.from("GPS"))).toBe(false);
    }
  });

  it("applies the EXIF orientation before dropping it", async () => {
    const rotated = await sharp(await photo(400, 200)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const { full } = await processImage(rotated);
    const meta = await sharp(full).metadata();
    expect(meta.width).toBe(200);
    expect(meta.height).toBe(400);
    expect(meta.orientation).toBeUndefined();
  });
});

describe("storage", () => {
  it("LocalStorage writes, deletes, ignores a missing file and never leaves its folder", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mercadito-up-"));
    try {
      const storage = new LocalStorage(dir);
      await storage.put("a.webp", Buffer.from("x"));
      expect((await fs.readFile(path.join(dir, "a.webp"))).toString()).toBe("x");
      await storage.delete("a.webp");
      await expect(fs.stat(path.join(dir, "a.webp"))).rejects.toThrow();
      await expect(storage.delete("a.webp")).resolves.toBeUndefined();
      await expect(storage.put("../escape.webp", Buffer.from("x"))).rejects.toThrow(/Invalid storage key/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("S3Storage sends a put with a long cache and a delete to the bucket", async () => {
    const send = vi.fn().mockResolvedValue({});
    const storage = new S3Storage({ send }, "bucket-1");

    await storage.put("a.webp", Buffer.from("x"), "image/webp");
    await storage.delete("a.webp");

    const [put, del] = send.mock.calls.map((c) => c[0]);
    expect(put.input).toMatchObject({ Bucket: "bucket-1", Key: "a.webp", ContentType: "image/webp" });
    expect(put.input.CacheControl).toContain("immutable");
    expect(del.input).toEqual({ Bucket: "bucket-1", Key: "a.webp" });
  });
});

describe("createImageUpload", () => {
  it("stores the full image and the thumbnail and records the upload with its public URLs", async () => {
    const storage = new MemoryStorage();
    db.upload.create.mockResolvedValue({});

    const result = await createImageUpload("user-1", await photo(1000, 800), storage);

    const data = db.upload.create.mock.calls[0][0].data;
    expect(data.userId).toBe("user-1");
    expect(data.key).toMatch(/^[0-9a-f-]{36}\.webp$/);
    expect(data.url).toBe(`${ENV.PUBLIC_UPLOADS_URL}/${data.key}`);
    expect(data.thumbUrl).toBe(`${ENV.PUBLIC_UPLOADS_URL}/${thumbKeyOf(data.key)}`);
    expect([...storage.files.keys()].sort()).toEqual([data.key, thumbKeyOf(data.key)].sort());
    expect(result).toEqual({ id: data.id, url: data.url, thumbUrl: data.thumbUrl });
    // attachedAt is not set: nothing uses the image yet
    expect(data).not.toHaveProperty("attachedAt");
  });

  it("stores nothing for an invalid image", async () => {
    const storage = new MemoryStorage();
    await expect(createImageUpload("user-1", Buffer.from("not an image"), storage)).rejects.toBeInstanceOf(InvalidImageError);
    expect(storage.files.size).toBe(0);
    expect(db.upload.create).not.toHaveBeenCalled();
  });

  it("removes the files when the record cannot be saved", async () => {
    const storage = new MemoryStorage();
    db.upload.create.mockRejectedValue(new Error("db down"));
    await expect(createImageUpload("user-1", await photo(), storage)).rejects.toThrow("db down");
    expect(storage.files.size).toBe(0);
  });
});

describe("ownership of an uploaded image", () => {
  const mine = `${ENV.PUBLIC_UPLOADS_URL}/mine.webp`;

  it("accepts an upload of the same user and marks it as used", async () => {
    db.upload.findUnique.mockResolvedValue({ userId: "u1" });
    expect(await checkUploadOwnership("u1", [mine])).toEqual({ ok: true });

    await markUploadsAttached([mine, "https://example.com/old.jpg", undefined]);
    expect(db.upload.updateMany).toHaveBeenCalledWith({
      where: { url: { in: [mine] }, attachedAt: null },
      data: { attachedAt: expect.any(Date) },
    });
  });

  it("refuses an upload of another user and one that does not exist", async () => {
    db.upload.findUnique.mockResolvedValueOnce({ userId: "someone-else" });
    expect((await checkUploadOwnership("u1", [mine])).ok).toBe(false);

    db.upload.findUnique.mockResolvedValueOnce(null);
    expect((await checkUploadOwnership("u1", [mine])).ok).toBe(false);
  });

  it("keeps old external URLs working without looking anything up", async () => {
    expect(await checkUploadOwnership("u1", ["https://example.com/old.jpg", null, undefined])).toEqual({ ok: true });
    expect(db.upload.findUnique).not.toHaveBeenCalled();
    await markUploadsAttached(["https://example.com/old.jpg"]);
    expect(db.upload.updateMany).not.toHaveBeenCalled();
  });

  it("does not fail the save when marking the upload as used fails", async () => {
    db.upload.updateMany.mockRejectedValue(new Error("db down"));
    await expect(markUploadsAttached([mine])).resolves.toBeUndefined();
  });
});

describe("cleanupOrphanUploads", () => {
  it("deletes the files and the record of what nothing used for more than 24 hours", async () => {
    const storage = new MemoryStorage();
    storage.files.set("old.webp", Buffer.from("x"));
    storage.files.set("old_thumb.webp", Buffer.from("x"));
    db.upload.findMany.mockResolvedValue([{ id: "1", key: "old.webp" }]);
    db.upload.deleteMany.mockResolvedValue({ count: 1 });
    const now = new Date("2026-12-05T12:00:00Z");

    const removed = await cleanupOrphanUploads(now, 24, storage);

    expect(removed).toBe(1);
    const where = db.upload.findMany.mock.calls[0][0].where;
    expect(where.attachedAt).toBeNull();
    expect(where.createdAt.lt).toEqual(new Date("2026-12-04T12:00:00Z"));
    expect(storage.files.size).toBe(0);
    // an upload that got used in the meantime is never deleted
    expect(db.upload.deleteMany).toHaveBeenCalledWith({ where: { id: "1", attachedAt: null } });
  });

  it("keeps going when one deletion fails", async () => {
    const storage: ObjectStorage = {
      put: async () => undefined,
      delete: vi.fn().mockRejectedValueOnce(new Error("s3 down")).mockResolvedValue(undefined),
    };
    db.upload.findMany.mockResolvedValue([
      { id: "1", key: "a.webp" },
      { id: "2", key: "b.webp" },
    ]);
    db.upload.deleteMany.mockResolvedValue({ count: 1 });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await cleanupOrphanUploads(new Date(), 24, storage)).toBe(1);
  });
});

// ---- the HTTP route
describe("POST /upload/image", () => {
  let dir: string;
  let app: express.Express;

  const token = (sub = "u1") => jwt.sign({ sub }, ENV.JWT_SECRET, { expiresIn: "5m" });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "mercadito-route-"));
    // The route builds its store from ENV, read when the module loads: point it at the temp folder first
    process.env.STORAGE_DRIVER = "local";
    process.env.LOCAL_UPLOADS_DIR = dir;
    vi.resetModules();
    const { default: uploadRouter } = await import("../modules/uploads/uploads.routes");
    app = express();
    app.use("/upload", uploadRouter);
    limiter.checkRateLimit.mockResolvedValue({ allowed: true, retryAfter: 0 });
    db.upload.create.mockResolvedValue({});
  });

  afterEach(async () => {
    delete process.env.LOCAL_UPLOADS_DIR;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("requires a session", async () => {
    const res = await request(app).post("/upload/image").attach("file", await photo(), "a.jpg");
    expect(res.status).toBe(401);
  });

  it("answers 201 with the URLs and writes both files", async () => {
    const res = await request(app).post("/upload/image").set("Authorization", `Bearer ${token()}`).attach("file", await photo(), "foto.jpg");

    expect(res.status).toBe(201);
    expect(res.body.data.url).toMatch(/\.webp$/);
    expect(res.body.data.thumbUrl).toMatch(/_thumb\.webp$/);
    expect((await fs.readdir(dir)).length).toBe(2);
  });

  it("answers 400 to a renamed executable and to a missing file", async () => {
    const auth = { Authorization: `Bearer ${token()}` };
    const exe = await request(app).post("/upload/image").set(auth).attach("file", Buffer.from("MZ" + "x".repeat(500)), { filename: "virus.jpg", contentType: "image/jpeg" });
    expect(exe.status).toBe(400);
    expect(await fs.readdir(dir)).toEqual([]);

    const none = await request(app).post("/upload/image").set(auth).field("a", "b");
    expect(none.status).toBe(400);
  });

  it("answers 413 above 5 MB", async () => {
    const big = Buffer.alloc(ENV.UPLOAD_MAX_BYTES + 1024, 1);
    const res = await request(app).post("/upload/image").set("Authorization", `Bearer ${token()}`).attach("file", big, { filename: "big.jpg", contentType: "image/jpeg" });
    expect(res.status).toBe(413);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("answers 429 with Retry-After past the per-minute limit, before reading the file", async () => {
    limiter.checkRateLimit.mockResolvedValue({ allowed: false, retryAfter: 33 });
    const res = await request(app).post("/upload/image").set("Authorization", `Bearer ${token()}`).attach("file", await photo(), "a.jpg");

    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("33");
    expect(limiter.checkRateLimit).toHaveBeenCalledWith("upload-rate:u1", ENV.UPLOAD_RATE_LIMIT_PER_MIN);
    expect(db.upload.create).not.toHaveBeenCalled();
  });
});
