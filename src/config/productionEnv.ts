/**
 * Checks that a production process is not running with example or missing settings (SPEC 16).
 * Pure: it receives the environment and returns the problems, so it is easy to test.
 * A server that refuses to start is better than one that runs with a secret everybody knows.
 */
const DEFAULT_SECRETS = new Set(["secretKey", "secretPwd", "changeme", "change-me", "secret", "password"]);
const MIN_SECRET_LENGTH = 32;

export function productionEnvProblems(env: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  const get = (key: string) => (env[key] ?? "").trim();

  const secret = (key: string) => {
    const value = get(key);
    if (!value) problems.push(`${key} is required`);
    else if (DEFAULT_SECRETS.has(value) || value.startsWith("replace-")) problems.push(`${key} still has an example value`);
    else if (value.length < MIN_SECRET_LENGTH) problems.push(`${key} must have at least ${MIN_SECRET_LENGTH} characters`);
  };
  secret("JWT_SECRET");
  secret("PWD_SECRET");

  if (!get("DATABASE_URL")) problems.push("DATABASE_URL is required");
  if (!get("REDIS_HOST")) problems.push("REDIS_HOST is required");

  const cors = get("CORS_ORIGIN");
  if (!cors) problems.push("CORS_ORIGIN is required");
  else if (cors === "*") problems.push("CORS_ORIGIN must list the real origin(s), not *");

  const appUrl = get("APP_URL");
  if (!appUrl) problems.push("APP_URL is required (it goes into the emails)");
  else if (/localhost|127\.0\.0\.1/.test(appUrl)) problems.push("APP_URL must be the public URL, not localhost");
  else if (!appUrl.startsWith("https://")) problems.push("APP_URL must use https");

  if (!get("SMTP_HOST")) problems.push("SMTP_HOST is required (without it emails are only logged)");
  if (!get("SMTP_FROM")) problems.push("SMTP_FROM is required");

  if (get("STORAGE_DRIVER") !== "s3") {
    problems.push("STORAGE_DRIVER must be s3 (the container disk is lost on every deploy)");
  } else {
    for (const key of ["S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY", "PUBLIC_UPLOADS_URL"]) {
      if (!get(key)) problems.push(`${key} is required with STORAGE_DRIVER=s3`);
    }
  }
  return problems;
}

export function assertProductionEnv(env: Record<string, string | undefined>): void {
  const problems = productionEnvProblems(env);
  if (problems.length > 0) {
    throw new Error(
      `Unsafe production configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}\nSee docs/operations.md`
    );
  }
}
