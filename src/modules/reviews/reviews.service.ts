import prisma from "../../config/prisma";
import { IServiceResponse } from "../../types";
import { ICreateReviewDto } from "./dtos/createReview.dto";
import { notifyNewReview } from "../../tools/notify.tool";

/** A failure that carries the HTTP status the controller must answer with */
export type ReviewResult<T> = IServiceResponse<T> & { status?: 400 | 403 | 404 | 500 };

interface ReviewRow {
  id: number;
  rating: number;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
  user?: { firstName: string | null; lastName: string | null };
}

/** What anyone may see of a review: first name and the initial of the last name only */
function toPublicReview(r: ReviewRow) {
  const last = (r.user?.lastName ?? "").trim();
  return {
    id: r.id,
    rating: r.rating,
    comment: r.comment,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    user: { firstName: r.user?.firstName ?? "", lastName: last ? `${last[0].toUpperCase()}.` : "" },
  };
}

const deliveredItem = (userId: string, productId: number) =>
  prisma.orderItem.findFirst({
    where: { productId, order: { userId, status: "delivered" } },
    include: { order: true },
  });

export async function createReviewService(
  userId: string,
  payload: ICreateReviewDto
): Promise<IServiceResponse<any>> {
  try {
    const { productId, rating, comment } = payload;
    if (rating < 1 || rating > 5)
      return { ok: false, message: "Rating must be between 1 and 5" };

    // Only allow reviews when the order has been delivered
    const delivered = await deliveredItem(userId, productId);

    if (!delivered) {
      return {
        ok: false,
        message: "You can only review a product after your order has been delivered",
      };
    }

    const review = await prisma.review.create({
      data: { userId, productId, rating, comment },
    });

    await notifyNewReview(productId, rating);

    return { ok: true, message: "Review created", data: review };
  } catch (error: any) {
    if (error?.code === "P2002")
      return { ok: false, message: "You already reviewed this product" };
    return { ok: false, message: "Error creating review" };
  }
}

export async function listProductReviewsService(
  productId: number,
  { page, limit }: { page: number; limit: number } = { page: 1, limit: 10 }
): Promise<IServiceResponse<any>> {
  try {
    const where = { productId };
    const [rows, summary] = await Promise.all([
      prisma.review.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
        include: { user: { select: { firstName: true, lastName: true } } },
      }),
      prisma.review.aggregate({ where, _avg: { rating: true }, _count: { _all: true } }),
    ]);
    const count = summary._count._all;
    return {
      ok: true,
      message: "Reviews fetched",
      data: {
        items: rows.map(toPublicReview),
        page,
        limit,
        total: count,
        count,
        average: summary._avg.rating == null ? null : Math.round(summary._avg.rating * 10) / 10,
      },
    };
  } catch (error) {
    return { ok: false, message: "Error fetching reviews" };
  }
}

/** What the product page needs to decide between the form, "already reviewed" and "not yet" */
export async function getMyReviewStatusService(
  userId: string,
  productId: number
): Promise<ReviewResult<{ canReview: boolean; review: ReturnType<typeof toPublicReview> | null }>> {
  try {
    const mine = await prisma.review.findUnique({ where: { userId_productId: { userId, productId } } });
    if (mine) return { ok: true, message: "Review status", data: { canReview: false, review: toPublicReview(mine) } };
    const delivered = await deliveredItem(userId, productId);
    return { ok: true, message: "Review status", data: { canReview: Boolean(delivered), review: null } };
  } catch (error) {
    return { ok: false, status: 500, message: "Error reading the review status" };
  }
}

/** Delivered products the user has not reviewed yet: they get a "Calificar" link in /orders */
export async function listPendingReviewProductsService(userId: string): Promise<ReviewResult<number[]>> {
  try {
    const [items, reviewed] = await Promise.all([
      prisma.orderItem.findMany({
        where: { order: { userId, status: "delivered" } },
        select: { productId: true },
        distinct: ["productId"],
      }),
      prisma.review.findMany({ where: { userId }, select: { productId: true } }),
    ]);
    const done = new Set(reviewed.map((r) => r.productId));
    return { ok: true, message: "Products to review", data: items.map((i) => i.productId).filter((id) => !done.has(id)) };
  } catch (error) {
    return { ok: false, status: 500, message: "Error reading the products to review" };
  }
}

async function ownReview(userId: string, id: number): Promise<ReviewResult<any>> {
  const review = await prisma.review.findUnique({ where: { id } });
  if (!review) return { ok: false, status: 404, message: "Review not found" };
  if (review.userId !== userId) return { ok: false, status: 403, message: "You can only change your own review" };
  return { ok: true, message: "Own review", data: review };
}

export async function updateReviewService(
  userId: string,
  id: number,
  changes: { rating?: number; comment?: string }
): Promise<ReviewResult<any>> {
  try {
    const found = await ownReview(userId, id);
    if (!found.ok) return found;
    const review = await prisma.review.update({
      where: { id },
      data: { rating: changes.rating, comment: changes.comment },
    });
    return { ok: true, message: "Review updated", data: toPublicReview(review) };
  } catch (error) {
    return { ok: false, status: 500, message: "Error updating the review" };
  }
}

export async function deleteReviewService(userId: string, id: number): Promise<ReviewResult<null>> {
  try {
    const found = await ownReview(userId, id);
    if (!found.ok) return found;
    await prisma.review.delete({ where: { id } });
    return { ok: true, message: "Review deleted", data: null };
  } catch (error) {
    return { ok: false, status: 500, message: "Error deleting the review" };
  }
}
