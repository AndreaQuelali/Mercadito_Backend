import { NextFunction, Request, Response } from "express";
import { ENV } from "../config/env.config";
import { checkRateLimit } from "../modules/search/searchRateLimit";

/**
 * Per-IP limit for a group of routes (SPEC 23). The IP is the visitor's only when TRUST_PROXY
 * is set behind a proxy. If Redis fails the request goes through: the limiter must not take the API down.
 */
export function ipRateLimit(name: string, limit: () => number, skip: (req: Request) => boolean = () => false) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (skip(req)) return next();
    try {
      const result = await checkRateLimit(`ip-rate:${name}:${req.ip}`, limit());
      if (!result.allowed) {
        res.setHeader("Retry-After", String(result.retryAfter));
        return res.status(429).send({ message: "Too many requests, try again later", status: 429, ok: false });
      }
    } catch (error) {
      console.warn(`[rate-limit] ${name} skipped:`, (error as Error).message);
    }
    next();
  };
}

/** Every route except the health check (the load balancer and Docker call it constantly) */
export const globalRateLimit = ipRateLimit("global", () => ENV.GLOBAL_RATE_LIMIT_PER_MIN, (req) => req.path === "/health");
/** Login, register, password reset and refresh */
export const authRateLimit = ipRateLimit("auth", () => ENV.AUTH_RATE_LIMIT_PER_MIN);
