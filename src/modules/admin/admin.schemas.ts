import * as z from "zod";
import { AccountStatus, Category, UserRole } from "@prisma/client";

const page = z.coerce.number().int().min(1).default(1).describe("Page, starting at 1");
const trimmed = (max: number) => z.string().trim().min(1).max(max);

export const ADMIN_PAGE_SIZE = 20;

export const ListUsersQuerySchema = z.object({
  q: trimmed(100).optional().describe("Searches first name, last name and email"),
  role: z.enum(UserRole).optional(),
  status: z.enum(AccountStatus).optional(),
  page,
});

export const ListProductsQuerySchema = z.object({
  q: trimmed(100).optional().describe("Searches the product name"),
  sellerId: z.string().uuid().optional(),
  category: z.enum(Category).optional(),
  hidden: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  page,
});

export const AuditQuerySchema = z.object({ page });

const reason = trimmed(300).describe("Why. Kept in the audit log");

export const UserStatusSchema = z.object({
  status: z.enum(AccountStatus),
  reason,
});

export const ProductVisibilitySchema = z.object({
  hidden: z.boolean(),
  reason,
});

export const DeleteReviewSchema = z.object({ reason });

export type UserStatusInput = z.infer<typeof UserStatusSchema>;
export type ProductVisibilityInput = z.infer<typeof ProductVisibilitySchema>;
