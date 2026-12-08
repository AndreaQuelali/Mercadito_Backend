import { Request, Response } from "express";
import { ENV } from "../../config/env.config";
import { SearchQuerySchema } from "./schemas/searchQuery.schema";
import { searchProductsService } from "./search.service";
import { checkSearchRateLimit } from "./searchRateLimit";

export const searchProducts = async (req: Request, res: Response) => {
  try {
    const parsed = SearchQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).send({
        message: ENV.NODE_ENV === "development" ? parsed.error.issues : "Bad request",
        status: 400,
        ok: false,
      });
    }

    // A session is limited per user as before; a visitor per IP, with a stricter limit
    const userId = req.user?.sub as string | undefined;
    const limit = userId
      ? await checkSearchRateLimit(userId)
      : await checkSearchRateLimit(`ip:${req.ip ?? "unknown"}`, ENV.SEARCH_RATE_LIMIT_PER_MIN_IP);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfter));
      return res.status(429).send({ message: "Too many searches, try again later", status: 429, ok: false });
    }

    const data = await searchProductsService(parsed.data);
    res.status(200).send({ message: "Search results", status: 200, ok: true, data });
  } catch (error) {
    console.error("[search] unexpected error", error);
    res.status(500).send({ message: "Error searching products", status: 500, ok: false });
  }
};
