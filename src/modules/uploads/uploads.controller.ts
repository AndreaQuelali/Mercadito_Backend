import { NextFunction, Request, Response } from "express";
import multer from "multer";
import { ENV } from "../../config/env.config";
import { checkRateLimit } from "../search/searchRateLimit";
import { InvalidImageError } from "./processImage";
import { createImageUpload } from "./uploads.service";

const fail = (res: Response, status: number, message: string) =>
  res.status(status).send({ message, status, ok: false });

/** In memory with a hard size cap: the file never touches the disk before it is validated */
const parseFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: ENV.UPLOAD_MAX_BYTES, files: 1, fields: 0 },
}).single("file");

/** Limit per user and minute; runs before the body is read so a flood costs almost nothing */
export const uploadRateLimit = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.sub as string | undefined;
    if (!userId) return fail(res, 401, "Unauthorized");
    const limit = await checkRateLimit(`upload-rate:${userId}`, ENV.UPLOAD_RATE_LIMIT_PER_MIN);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfter));
      return fail(res, 429, "Too many uploads, try again later");
    }
    next();
  } catch (error) {
    console.error("[uploads] rate limit error", error);
    fail(res, 500, "Error uploading the image");
  }
};

export const uploadImage = (req: Request, res: Response) => {
  parseFile(req, res, async (error: unknown) => {
    try {
      if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE") return fail(res, 413, "The image is larger than 5 MB");
        return fail(res, 400, "Invalid upload");
      }
      if (error) throw error;
      if (!req.file) return fail(res, 400, 'Send the image in a multipart field named "file"');

      const data = await createImageUpload(req.user?.sub as string, req.file.buffer);
      return res.status(201).send({ message: "Image uploaded", status: 201, ok: true, data });
    } catch (e) {
      if (e instanceof InvalidImageError) return fail(res, 400, e.message);
      console.error("[uploads] unexpected error", e);
      return fail(res, 500, "Error uploading the image");
    }
  });
};
