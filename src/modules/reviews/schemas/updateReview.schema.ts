import * as z from "zod";

export const REVIEW_COMMENT_MAX = 500;

export const UpdateReviewSchema = z
  .object({
    rating: z.number().int().min(1, "Rating must be at least 1").max(5, "Rating must be at most 5").optional(),
    comment: z.string().max(REVIEW_COMMENT_MAX).optional(),
  })
  .refine((v) => v.rating !== undefined || v.comment !== undefined, { message: "Nothing to update" });

export type UpdateReviewInput = z.infer<typeof UpdateReviewSchema>;
