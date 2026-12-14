import { randomUUID } from "crypto";
import prisma from "../../config/prisma";
import { ENV } from "../../config/env.config";
import { processImage } from "./processImage";
import { getStorage, ObjectStorage } from "./storage";

export interface UploadedImage {
  id: string;
  url: string;
  thumbUrl: string;
}

const WEBP = "image/webp";

/** The thumbnail of `<id>.webp` is always `<id>_thumb.webp` */
export const thumbKeyOf = (key: string) => key.replace(/\.webp$/, "_thumb.webp");

const publicUrl = (key: string) => `${ENV.PUBLIC_UPLOADS_URL}/${key}`;

/**
 * Validates and processes the image, stores the full size and the thumbnail and records the upload.
 * Throws InvalidImageError for anything that is not a real JPG, PNG or WebP.
 */
export async function createImageUpload(
  userId: string,
  file: Buffer,
  storage: ObjectStorage = getStorage()
): Promise<UploadedImage> {
  const { full, thumb } = await processImage(file);

  const id = randomUUID();
  const key = `${id}.webp`;
  const thumbKey = thumbKeyOf(key);
  await storage.put(key, full, WEBP);
  try {
    await storage.put(thumbKey, thumb, WEBP);
    await prisma.upload.create({
      data: { id, userId, key, url: publicUrl(key), thumbUrl: publicUrl(thumbKey), bytes: full.length },
    });
  } catch (error) {
    // Never leave files nobody knows about
    await Promise.allSettled([storage.delete(key), storage.delete(thumbKey)]);
    throw error;
  }
  return { id, url: publicUrl(key), thumbUrl: publicUrl(thumbKey) };
}

const isOurs = (url: string) => url.startsWith(`${ENV.PUBLIC_UPLOADS_URL}/`);

/**
 * An image URL is either OURS (an upload) or an old external one (still valid, SPEC 14).
 * Ours must belong to the same user: nobody can reuse someone else's upload.
 */
export async function checkUploadOwnership(
  userId: string,
  urls: (string | null | undefined)[]
): Promise<{ ok: true } | { ok: false; message: string }> {
  for (const url of urls) {
    if (!url || !isOurs(url)) continue;
    const upload = await prisma.upload.findUnique({ where: { url }, select: { userId: true } });
    if (!upload || upload.userId !== userId) {
      return { ok: false, message: "The image is not one of your uploads" };
    }
  }
  return { ok: true };
}

/** Marks the uploads as used so the cleanup never deletes them */
export async function markUploadsAttached(urls: (string | null | undefined)[]): Promise<void> {
  const ours = urls.filter((u): u is string => !!u && isOurs(u));
  if (ours.length === 0) return;
  try {
    await prisma.upload.updateMany({ where: { url: { in: ours }, attachedAt: null }, data: { attachedAt: new Date() } });
  } catch (error) {
    // The record was saved; a failure here only means the cleanup could remove the file later
    console.error("[uploads] could not mark the uploads as used", error);
  }
}

/**
 * Deletes the uploads that nothing used within the TTL (files first, then the record).
 * Returns how many were removed. Safe to run on several instances at once.
 */
export async function cleanupOrphanUploads(
  now: Date = new Date(),
  ttlHours: number = ENV.UPLOAD_ORPHAN_TTL_HOURS,
  storage: ObjectStorage = getStorage(),
  batch = 100
): Promise<number> {
  const cutoff = new Date(now.getTime() - ttlHours * 3_600_000);
  const orphans = await prisma.upload.findMany({
    where: { attachedAt: null, createdAt: { lt: cutoff } },
    select: { id: true, key: true },
    orderBy: { createdAt: "asc" },
    take: batch,
  });

  let removed = 0;
  for (const o of orphans) {
    try {
      await storage.delete(o.key);
      await storage.delete(thumbKeyOf(o.key));
      await prisma.upload.deleteMany({ where: { id: o.id, attachedAt: null } });
      removed++;
    } catch (error) {
      console.error(`[uploads] could not delete the orphan upload ${o.id}`, error);
    }
  }
  return removed;
}

const CLEANUP_EVERY_MS = 60 * 60 * 1000;

/** Hourly cleanup of the uploads that were never used. Returns a stop function (used by tests) */
export function startUploadCleanup(): () => void {
  const run = () =>
    cleanupOrphanUploads().then(
      (n) => n > 0 && console.log(`[uploads] removed ${n} unused upload(s)`),
      (error) => console.error("[uploads] cleanup failed", error)
    );
  void run();
  const timer = setInterval(run, CLEANUP_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
