/** Minimal object store behind the uploads (SPEC 14): local disk in dev and tests, S3-compatible in production */
export interface ObjectStorage {
  /** Stores the bytes under the key (a relative path such as `<uuid>.webp`) */
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Deletes the object; a missing one is not an error */
  delete(key: string): Promise<void>;
}
