import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ObjectStorage } from "./storage";

/** The only two calls the storage makes, so tests can pass a fake client */
export interface S3Like {
  send(command: PutObjectCommand | DeleteObjectCommand): Promise<unknown>;
}

/** Any S3-compatible service (Cloudflare R2, MinIO, AWS S3): the provider is chosen with the env variables */
export class S3Storage implements ObjectStorage {
  constructor(
    private readonly client: S3Like,
    private readonly bucket: string
  ) {}

  static fromConfig(cfg: { endpoint: string; region: string; accessKey: string; secretKey: string; bucket: string }): S3Storage {
    const client = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint || undefined,
      forcePathStyle: Boolean(cfg.endpoint),
      credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
    });
    return new S3Storage(client, cfg.bucket);
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        // Names are random and never change, so they can be cached for a long time (CDN friendly)
        CacheControl: "public, max-age=31536000, immutable",
      })
    );
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
