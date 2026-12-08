import * as z from "zod";

export const ListReviewsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type ListReviewsQuery = z.infer<typeof ListReviewsQuerySchema>;
