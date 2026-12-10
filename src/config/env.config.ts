import dotenv from "dotenv";
import { assertProductionEnv } from "./productionEnv";
dotenv.config();

// Fail fast on a missing or example configuration so it is caught at startup (SPEC 16)
if (process.env.NODE_ENV === "production") {
  assertProductionEnv(process.env);
}

// The fake embeddings provider is deterministic and only meant for tests
if (process.env.EMBEDDINGS_PROVIDER === "fake" && process.env.NODE_ENV !== "test") {
  throw new Error("EMBEDDINGS_PROVIDER=fake is only allowed when NODE_ENV=test");
}

// Same for the scripted assistant model used by the API e2e tests
if (process.env.LLM_PROVIDER === "fake" && process.env.NODE_ENV !== "test") {
  throw new Error("LLM_PROVIDER=fake is only allowed when NODE_ENV=test");
}

const positiveNumber =(raw: string | undefined, fallback: number) => {
    const n = raw === undefined || raw === "" ? NaN : Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const ENV = {
    PORT: process.env.PORT || 3000,
    POSTGRES_USER: process.env.POSTGRES_USER || "andy",
    POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD || "mercadito123",
    POSTGRES_DB: process.env.POSTGRES_DB || "mercaditoDB",
    PGDATA: process.env.PGDATA || "/var/lib/postgresql/data/pgdata",
    PGHOST: process.env.PGHOST || "localhost",
    PGPORT: process.env.PGPORT || 5433,
    NODE_ENV: process.env.NODE_ENV || "development",
    /** IMPORTANT: always set a strong secret in production */
    JWT_SECRET: process.env.JWT_SECRET || "secretKey",
    /** Serve Swagger UI at /docs and the raw spec at /docs.json. On by default except in production */
    ENABLE_DOCS: process.env.ENABLE_DOCS
        ? process.env.ENABLE_DOCS === "true"
        : process.env.NODE_ENV !== "production",
    /** Access token lifetime (jsonwebtoken format: "15m", "1h"...). Kept short; sessions last via refresh tokens */
    ACCESS_TOKEN_TTL: process.env.ACCESS_TOKEN_TTL || "15m",
    /** Refresh token / session lifetime in seconds (default 7 days) */
    REFRESH_TOKEN_TTL_SECONDS: Number(process.env.REFRESH_TOKEN_TTL_SECONDS) > 0
        ? Number(process.env.REFRESH_TOKEN_TTL_SECONDS)
        : 60 * 60 * 24 * 7,
    /** Wrong current-password attempts (change password / email / delete account) before a 429, per user */
    PASSWORD_MAX_ATTEMPTS: positiveNumber(process.env.PASSWORD_MAX_ATTEMPTS, 5),
    /** Seconds the wrong-attempt counter lasts and a locked user waits */
    PASSWORD_ATTEMPT_WINDOW_SECONDS: positiveNumber(process.env.PASSWORD_ATTEMPT_WINDOW_SECONDS, 900),
    /** Minutes a new-email confirmation link stays valid */
    EMAIL_CHANGE_TTL_MINUTES: positiveNumber(process.env.EMAIL_CHANGE_TTL_MINUTES, 60),
    /** Where the contact form of /ayuda sends its messages (SPEC 21) */
    CONTACT_EMAIL: process.env.CONTACT_EMAIL || "soporte@mercadito.app",
    /** Contact messages per IP and hour */
    CONTACT_RATE_LIMIT_PER_HOUR: positiveNumber(process.env.CONTACT_RATE_LIMIT_PER_HOUR, 5),
    PWD_SECRET: process.env.PWD_SECRET || "secretPwd",
    /** bcrypt rounds — valid range 1-31; 10-12 recommended */
    SALTS: Number(process.env.SALTS) || 10,
    REDIS_HOST: process.env.REDIS_HOST || "localhost",
    REDIS_PORT: process.env.REDIS_PORT || 6379,
    /** Frontend origin for CORS (comma-separated list or * for all) */
    CORS_ORIGIN: process.env.CORS_ORIGIN || "*",
    /** Frontend base URL used in password-reset emails */
    APP_URL: process.env.APP_URL || "http://localhost:4200",
    /** A seller gets a stock:low event when a sale leaves a product at or below this stock */
    LOW_STOCK_THRESHOLD: (() => {
        const raw = process.env.LOW_STOCK_THRESHOLD;
        const n = raw === undefined || raw === "" ? NaN : Number(raw);
        return Number.isInteger(n) && n >= 0 ? n : 5;
    })(),
    // SMTP settings — leave empty to use console-log fallback in dev
    SMTP_HOST: process.env.SMTP_HOST || "",
    SMTP_PORT: Number(process.env.SMTP_PORT) || 587,
    SMTP_USER: process.env.SMTP_USER || "",
    SMTP_PASS: process.env.SMTP_PASS || "",
    SMTP_FROM: process.env.SMTP_FROM || "noreply@mercadito.app",
    // Semantic search. Without a Voyage key nothing is indexed and search runs in text-only mode
    VOYAGE_API_KEY: process.env.VOYAGE_API_KEY || "",
    VOYAGE_MODEL: process.env.VOYAGE_MODEL || "voyage-3.5-lite",
    /** "voyage" (default) or "fake" (deterministic, NODE_ENV=test only) */
    EMBEDDINGS_PROVIDER: process.env.EMBEDDINGS_PROVIDER === "fake" ? "fake" : "voyage",
    /** Minimum cosine similarity for a vector candidate to enter the ranking (calibrated with npm run eval:search, see SPEC 08) */
    SEARCH_MIN_SIMILARITY: (() => {
        const n = Number(process.env.SEARCH_MIN_SIMILARITY);
        return process.env.SEARCH_MIN_SIMILARITY && Number.isFinite(n) && n >= -1 && n <= 1 ? n : 0.47;
    })(),
    /** Searches allowed per user and minute */
    SEARCH_RATE_LIMIT_PER_MIN: Math.floor(positiveNumber(process.env.SEARCH_RATE_LIMIT_PER_MIN, 30)),
    /** Searches allowed per IP and minute for visitors without a session (SPEC 19) */
    SEARCH_RATE_LIMIT_PER_MIN_IP: Math.floor(positiveNumber(process.env.SEARCH_RATE_LIMIT_PER_MIN_IP, 10)),
    // Image uploads (SPEC 14)
    /** "local" (disk, dev and tests) or "s3" (any S3-compatible service) */
    STORAGE_DRIVER: process.env.STORAGE_DRIVER === "s3" ? "s3" : "local",
    /** Folder of the local store, served at /uploads */
    LOCAL_UPLOADS_DIR: process.env.LOCAL_UPLOADS_DIR || "uploads",
    /** Public base URL of the stored files, no trailing slash. Local default: this server's /uploads */
    PUBLIC_UPLOADS_URL: (process.env.PUBLIC_UPLOADS_URL || `http://localhost:${process.env.PORT || 3000}/uploads`).replace(/\/+$/, ""),
    S3_ENDPOINT: process.env.S3_ENDPOINT || "",
    S3_REGION: process.env.S3_REGION || "auto",
    S3_BUCKET: process.env.S3_BUCKET || "",
    S3_ACCESS_KEY: process.env.S3_ACCESS_KEY || "",
    S3_SECRET_KEY: process.env.S3_SECRET_KEY || "",
    /** Largest upload accepted, in bytes (5 MB) */
    UPLOAD_MAX_BYTES: Math.floor(positiveNumber(process.env.UPLOAD_MAX_BYTES, 5 * 1024 * 1024)),
    /** Uploads allowed per user and minute */
    UPLOAD_RATE_LIMIT_PER_MIN: Math.floor(positiveNumber(process.env.UPLOAD_RATE_LIMIT_PER_MIN, 10)),
    /** Hours after which an upload that nothing uses is deleted */
    UPLOAD_ORPHAN_TTL_HOURS: positiveNumber(process.env.UPLOAD_ORPHAN_TTL_HOURS, 24),
    /** Express "trust proxy" setting (number of hops or "true"). Set it behind Nginx so req.ip is the visitor, not the proxy */
    TRUST_PROXY: process.env.TRUST_PROXY || "",
    // Shopping assistant (SPEC 09). Without an OpenAI key the assistant is disabled
    OPENAI_API_KEY: process.env.OPENAI_API_KEY || "",
    OPENAI_MODEL: process.env.OPENAI_MODEL || "gpt-6-luna",
    /** "openai" (default) or "fake" (scripted, NODE_ENV=test only) */
    LLM_PROVIDER: process.env.LLM_PROVIDER === "fake" ? "fake" : "openai",
    /** Assistant messages allowed per user and minute */
    ASSISTANT_RATE_LIMIT_PER_MIN: Math.floor(positiveNumber(process.env.ASSISTANT_RATE_LIMIT_PER_MIN, 10)),
    /** Max time of one call to the model, in milliseconds */
    ASSISTANT_TIMEOUT_MS: Math.floor(positiveNumber(process.env.ASSISTANT_TIMEOUT_MS, 30000)),
    /** Master switch of the assistant: set to "false" to turn it off without removing the key (restart the process) */
    ASSISTANT_ENABLED: !/^(false|0|off|no)$/i.test((process.env.ASSISTANT_ENABLED ?? "").trim()),
    /** Daily token budget per user and for everyone together (UTC day). 0 = no limit */
    ASSISTANT_DAILY_TOKENS_PER_USER: Math.floor(Number(process.env.ASSISTANT_DAILY_TOKENS_PER_USER ?? 50000)) || 0,
    ASSISTANT_DAILY_TOKENS_TOTAL: Math.floor(Number(process.env.ASSISTANT_DAILY_TOKENS_TOTAL ?? 1000000)) || 0,
    // Assistant voice (SPEC 24). Uses the same OPENAI_API_KEY; the fake provider follows LLM_PROVIDER=fake
    /** Master switch of the voice: set to "false" to turn it off (restart the process) */
    VOICE_ENABLED: !/^(false|0|off|no)$/i.test((process.env.VOICE_ENABLED ?? "").trim()),
    OPENAI_STT_MODEL: process.env.OPENAI_STT_MODEL || "gpt-4o-mini-transcribe",
    OPENAI_TTS_MODEL: process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts",
    OPENAI_TTS_VOICE: process.env.OPENAI_TTS_VOICE || "coral",
    /** Largest audio accepted, in bytes (1 MB) */
    VOICE_MAX_AUDIO_BYTES: Math.floor(positiveNumber(process.env.VOICE_MAX_AUDIO_BYTES, 1048576)),
    /** Longest audio accepted, in seconds */
    VOICE_MAX_AUDIO_SECONDS: positiveNumber(process.env.VOICE_MAX_AUDIO_SECONDS, 30),
    /** Dictations and syntheses allowed per user and minute (each one has its own quota) */
    VOICE_RATE_LIMIT_PER_MIN: Math.floor(positiveNumber(process.env.VOICE_RATE_LIMIT_PER_MIN, 10)),
    /** Daily (UTC) cap per user of transcribed audio seconds and synthesized characters. 0 = no limit */
    VOICE_DAILY_STT_SECONDS: Math.floor(Number(process.env.VOICE_DAILY_STT_SECONDS ?? 600)) || 0,
    VOICE_DAILY_TTS_CHARS: Math.floor(Number(process.env.VOICE_DAILY_TTS_CHARS ?? 20000)) || 0,
    /** Failed logins per email before it is locked for LOGIN_LOCK_SECONDS */
    LOGIN_MAX_ATTEMPTS: positiveNumber(process.env.LOGIN_MAX_ATTEMPTS, 10),
    LOGIN_LOCK_SECONDS: positiveNumber(process.env.LOGIN_LOCK_SECONDS, 900),
    /** Requests per IP and minute: every route, and the /auth routes on their own */
    GLOBAL_RATE_LIMIT_PER_MIN: positiveNumber(process.env.GLOBAL_RATE_LIMIT_PER_MIN, 300),
    AUTH_RATE_LIMIT_PER_MIN: positiveNumber(process.env.AUTH_RATE_LIMIT_PER_MIN, 30),
}
