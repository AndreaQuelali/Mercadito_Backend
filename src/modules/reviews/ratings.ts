import prisma from "../../config/prisma";

export interface RatingSummary {
  /** Average rounded to one decimal, null when the product has no reviews */
  ratingAverage: number | null;
  ratingCount: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Ratings of many products in ONE aggregated query (never one query per product) */
export async function ratingSummaries(productIds: number[]): Promise<Map<number, RatingSummary>> {
  const summaries = new Map<number, RatingSummary>();
  if (productIds.length === 0) return summaries;

  const rows = await prisma.review.groupBy({
    by: ["productId"],
    where: { productId: { in: productIds } },
    _avg: { rating: true },
    _count: { _all: true },
  });
  for (const r of rows) {
    summaries.set(r.productId, {
      ratingAverage: r._avg.rating == null ? null : round1(r._avg.rating),
      ratingCount: r._count._all,
    });
  }
  return summaries;
}

/**
 * Adds ratingAverage / ratingCount to products. The rating is computed, never stored (SPEC 15),
 * and a failure here must not break the catalog: the products come back without reviews.
 */
export async function withRatings<T extends { id: number }>(items: T[]): Promise<(T & RatingSummary)[]> {
  let summaries = new Map<number, RatingSummary>();
  try {
    summaries = await ratingSummaries(items.map((i) => i.id));
  } catch (error) {
    console.warn("[reviews] ratings unavailable:", (error as Error).message);
  }
  return items.map((i) => ({
    ...i,
    ratingAverage: summaries.get(i.id)?.ratingAverage ?? null,
    ratingCount: summaries.get(i.id)?.ratingCount ?? 0,
  }));
}
