import sharp from "sharp";

export class InvalidImageError extends Error {
  constructor(message = "The file is not a valid image (JPG, PNG or WebP)") {
    super(message);
    this.name = "InvalidImageError";
  }
}

export interface ProcessedImage {
  full: Buffer;
  thumb: Buffer;
}

const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp"]);
export const MAX_SIDE = 1600;
export const THUMB_SIDE = 400;
/** Refuses images that would decode to a huge bitmap (a 5 MB file can hold a very large PNG) */
const MAX_PIXELS = 40_000_000;

const open = (input: Buffer) => sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" });

/**
 * Checks the REAL type of the file from its bytes (not its name or Content-Type), fixes the
 * orientation, drops every metadata block (location, device) and re-encodes to WebP in two sizes.
 */
export async function processImage(input: Buffer): Promise<ProcessedImage> {
  if (input.length === 0) throw new InvalidImageError("The file is empty");
  try {
    const meta = await open(input).metadata();
    if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) throw new InvalidImageError();

    // sharp keeps no metadata unless asked to (no withMetadata): EXIF/GPS never reach the output
    const resize = (side: number) =>
      open(input).rotate().resize({ width: side, height: side, fit: "inside", withoutEnlargement: true });
    const [full, thumb] = await Promise.all([
      resize(MAX_SIDE).webp({ quality: 82 }).toBuffer(),
      resize(THUMB_SIDE).webp({ quality: 75 }).toBuffer(),
    ]);
    return { full, thumb };
  } catch (error) {
    if (error instanceof InvalidImageError) throw error;
    // Corrupt, truncated or too large to decode
    throw new InvalidImageError();
  }
}
