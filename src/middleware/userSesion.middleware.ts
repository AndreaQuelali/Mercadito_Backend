import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { ENV } from "../config/env.config";
import { isSuspended } from "../tools/refreshToken.tool";

declare global {
  namespace Express {
    interface Request {
      user?: any;
    }
  }
}
/**
 * Like validateSesionUser but never refuses: a valid Bearer token fills req.user,
 * anything else continues as a visitor (req.user stays undefined).
 */
export const optionalSesionUser = (req: Request, _res: Response, next: NextFunction) => {
  const [type, token] = (req.headers.authorization ?? "").split(" ");
  if (type !== "Bearer" || !token) return next();
  try {
    req.user = jwt.verify(token, ENV.JWT_SECRET);
  } catch {
    // an expired or malformed token is treated as no session
  }
  next();
};

export const validateSesionUser = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { authorization } = req.headers;

    if (!authorization) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const [type, token] = authorization.split(" ");
    if (type !== "Bearer") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    jwt.verify(token, ENV.JWT_SECRET, async (error, decoded) => {
      if (error || !decoded) {
        console.error("Error validating the JWT", error);
        return res.status(401).send({
          message: "Unauthorized",
        });
      }

      // A suspended account loses its open session at once. Fails open if Redis is down.
      const userId = (decoded as { sub?: string }).sub;
      if (userId) {
        try {
          if (await isSuspended(userId)) {
            return res.status(403).send({ message: "Account suspended", status: 403, ok: false });
          }
        } catch (e) {
          console.warn("[auth] could not check the suspension flag:", (e as Error).message);
        }
      }

      req.user = decoded;
      next();
    });
  } catch (error) {
    console.error("Error validating the session", error);
  }
};
