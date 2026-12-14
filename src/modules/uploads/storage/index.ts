import { ENV } from "../../../config/env.config";
import { LocalStorage } from "./local.storage";
import { S3Storage } from "./s3.storage";
import { ObjectStorage } from "./storage";

let instance: ObjectStorage | null = null;

/** The configured store (STORAGE_DRIVER=local|s3), created on first use */
export function getStorage(): ObjectStorage {
  if (!instance) {
    instance =
      ENV.STORAGE_DRIVER === "s3"
        ? S3Storage.fromConfig({
            endpoint: ENV.S3_ENDPOINT,
            region: ENV.S3_REGION,
            accessKey: ENV.S3_ACCESS_KEY,
            secretKey: ENV.S3_SECRET_KEY,
            bucket: ENV.S3_BUCKET,
          })
        : new LocalStorage(ENV.LOCAL_UPLOADS_DIR);
  }
  return instance;
}

export type { ObjectStorage } from "./storage";
