import { vi } from "vitest";

// The session middleware asks Redis whether the account is suspended (SPEC 20).
// Tests never open a Redis connection: nobody is suspended unless a test says so.
vi.mock("../tools/refreshToken.tool", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../tools/refreshToken.tool")>()),
  isSuspended: vi.fn(async () => false),
}));

// Login lockout counters live in Redis (SPEC 23): tests never open a connection, nobody is locked.
vi.mock("../modules/auth/loginLockout", () => ({
  loginLockedFor: vi.fn(async () => 0),
  registerLoginFailure: vi.fn(async () => undefined),
  clearLoginFailures: vi.fn(async () => undefined),
}));
