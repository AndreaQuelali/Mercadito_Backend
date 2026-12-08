import { Prisma } from "@prisma/client";
import prisma from "../../config/prisma";
import { clearSuspended, markSuspended, revokeUserSessions } from "../../tools/refreshToken.tool";
import { notifyUser } from "../../tools/notify.tool";
import { ADMIN_PAGE_SIZE } from "./admin.schemas";

/** A service result that already knows the HTTP status to answer with */
export type AdminResult<T = unknown> =
  | { ok: true; message: string; data: T }
  | { ok: false; status: 400 | 404 | 409 | 500; message: string };

const fail = (status: 400 | 404 | 409 | 500, message: string): AdminResult<never> => ({ ok: false, status, message });
const done = <T>(message: string, data: T): AdminResult<T> => ({ ok: true, message, data });

const pageArgs = (page: number) => ({ skip: (page - 1) * ADMIN_PAGE_SIZE, take: ADMIN_PAGE_SIZE });
const pageInfo = (page: number, total: number) => ({ page, pageSize: ADMIN_PAGE_SIZE, total });

const userListSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  role: true,
  status: true,
  suspendedReason: true,
  createdAt: true,
  deletedAt: true,
} satisfies Prisma.UserSelect;

export async function listUsersService(q: {
  q?: string;
  role?: "user" | "admin";
  status?: "active" | "suspended";
  page: number;
}): Promise<AdminResult> {
  try {
    const where: Prisma.UserWhereInput = {
      ...(q.role ? { role: q.role } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q
        ? {
            OR: [
              { firstName: { contains: q.q, mode: "insensitive" } },
              { lastName: { contains: q.q, mode: "insensitive" } },
              { email: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.user.findMany({ where, select: userListSelect, orderBy: { createdAt: "desc" }, ...pageArgs(q.page) }),
      prisma.user.count({ where }),
    ]);
    return done("Users", { items, ...pageInfo(q.page, total) });
  } catch {
    return fail(500, "Error listing users");
  }
}

export async function getUserService(id: string): Promise<AdminResult> {
  try {
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        ...userListSelect,
        phoneNumber: true,
        city: true,
        country: true,
        seller: { select: { id: true, businessName: true, status: true } },
        _count: { select: { orders: true, reviews: true } },
      },
    });
    if (!user) return fail(404, "User not found");
    const { _count, ...rest } = user;
    return done("User", { ...rest, ordersCount: _count.orders, reviewsCount: _count.reviews });
  } catch {
    return fail(500, "Error fetching user");
  }
}

export async function setUserStatusService(
  adminId: string,
  targetId: string,
  input: { status: "active" | "suspended"; reason: string }
): Promise<AdminResult> {
  try {
    const target = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true, role: true, status: true } });
    if (!target) return fail(404, "User not found");

    const suspending = input.status === "suspended";
    if (suspending && targetId === adminId) return fail(409, "You cannot suspend yourself");
    if (target.status === input.status) {
      return fail(409, suspending ? "The account is already suspended" : "The account is already active");
    }
    if (suspending && target.role === "admin") {
      const otherActiveAdmins = await prisma.user.count({
        where: { role: "admin", status: "active", id: { not: target.id } },
      });
      if (otherActiveAdmins === 0) return fail(409, "You cannot suspend the last active admin");
    }

    const [updated] = await prisma.$transaction([
      prisma.user.update({
        where: { id: targetId },
        data: { status: input.status, suspendedReason: suspending ? input.reason : null },
        select: userListSelect,
      }),
      prisma.adminAction.create({
        data: {
          adminId,
          action: suspending ? "user:suspend" : "user:reactivate",
          targetType: "user",
          targetId,
          reason: input.reason,
        },
      }),
    ]);

    // After the commit: close the open sessions (refresh tokens + the access token already issued)
    if (suspending) {
      await markSuspended(targetId);
      await revokeUserSessions(targetId);
    } else {
      await clearSuspended(targetId);
    }
    return done(suspending ? "Account suspended" : "Account reactivated", updated);
  } catch {
    return fail(500, "Error updating the account");
  }
}

export async function listProductsService(q: {
  q?: string;
  sellerId?: string;
  category?: string;
  hidden?: boolean;
  page: number;
}): Promise<AdminResult> {
  try {
    const where: Prisma.ProductWhereInput = {
      ...(q.q ? { name: { contains: q.q, mode: "insensitive" } } : {}),
      ...(q.sellerId ? { sellerId: q.sellerId } : {}),
      ...(q.category ? { category: q.category as any } : {}),
      ...(q.hidden !== undefined ? { hidden: q.hidden } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where,
        select: {
          id: true,
          name: true,
          price: true,
          stock: true,
          category: true,
          image: true,
          hidden: true,
          hiddenReason: true,
          createdAt: true,
          seller: { select: { id: true, businessName: true } },
        },
        orderBy: { createdAt: "desc" },
        ...pageArgs(q.page),
      }),
      prisma.product.count({ where }),
    ]);
    return done("Products", { items, ...pageInfo(q.page, total) });
  } catch {
    return fail(500, "Error listing products");
  }
}

export async function setProductVisibilityService(
  adminId: string,
  productId: number,
  input: { hidden: boolean; reason: string }
): Promise<AdminResult> {
  try {
    const product = await prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, name: true, hidden: true, seller: { select: { userId: true } } },
    });
    if (!product) return fail(404, "Product not found");
    if (product.hidden === input.hidden) {
      return fail(409, input.hidden ? "The product is already hidden" : "The product is already visible");
    }

    const [updated] = await prisma.$transaction([
      prisma.product.update({
        where: { id: productId },
        data: { hidden: input.hidden, hiddenReason: input.hidden ? input.reason : null },
        select: { id: true, name: true, hidden: true, hiddenReason: true },
      }),
      prisma.adminAction.create({
        data: {
          adminId,
          action: input.hidden ? "product:hide" : "product:show",
          targetType: "product",
          targetId: String(productId),
          reason: input.reason,
        },
      }),
    ]);

    if (product.seller?.userId) {
      await notifyUser(product.seller.userId, input.hidden ? "product:hidden" : "product:shown", {
        productId,
        name: product.name,
        ...(input.hidden ? { reason: input.reason } : {}),
      });
    }
    return done(input.hidden ? "Product hidden" : "Product visible again", updated);
  } catch {
    return fail(500, "Error updating the product");
  }
}

export async function deleteReviewService(
  adminId: string,
  reviewId: number,
  reason: string
): Promise<AdminResult> {
  try {
    const review = await prisma.review.findUnique({ where: { id: reviewId }, select: { id: true, productId: true } });
    if (!review) return fail(404, "Review not found");

    await prisma.$transaction([
      prisma.review.delete({ where: { id: reviewId } }),
      prisma.adminAction.create({
        data: { adminId, action: "review:delete", targetType: "review", targetId: String(reviewId), reason },
      }),
    ]);
    // The rating is computed from the reviews (SPEC 15), so the average is already up to date
    return done("Review deleted", { id: reviewId, productId: review.productId });
  } catch {
    return fail(500, "Error deleting the review");
  }
}

export async function listAuditService(page: number): Promise<AdminResult> {
  try {
    const [rows, total] = await Promise.all([
      prisma.adminAction.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...pageArgs(page) }),
      prisma.adminAction.count(),
    ]);
    const adminIds = [...new Set(rows.map((r) => r.adminId))];
    const admins = adminIds.length
      ? await prisma.user.findMany({
          where: { id: { in: adminIds } },
          select: { id: true, firstName: true, lastName: true, email: true },
        })
      : [];
    const byId = new Map(admins.map((a) => [a.id, a]));
    const items = rows.map((r) => ({
      ...r,
      admin: byId.get(r.adminId)
        ? { name: `${byId.get(r.adminId)!.firstName} ${byId.get(r.adminId)!.lastName}`.trim(), email: byId.get(r.adminId)!.email }
        : null,
    }));
    return done("Audit log", { items, ...pageInfo(page, total) });
  } catch {
    return fail(500, "Error fetching the audit log");
  }
}
