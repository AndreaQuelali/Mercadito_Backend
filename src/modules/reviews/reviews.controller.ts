import { Request, Response } from "express";
import {
  createReviewService,
  deleteReviewService,
  getMyReviewStatusService,
  listPendingReviewProductsService,
  listProductReviewsService,
  updateReviewService,
} from "./reviews.service";
import { CreateReviewSchema } from "./schemas/createReview.schema";
import { ListReviewsQuerySchema } from "./schemas/reviewQuery.schema";
import { UpdateReviewSchema } from "./schemas/updateReview.schema";
import { ENV } from "../../config/env.config";

const bad = (res: Response, issues: unknown) =>
  res.status(400).send({
    message: ENV.NODE_ENV === "development" ? issues : "Bad request",
    status: 400,
    ok: false,
  });

const fail = (res: Response, status: number, message: string) =>
  res.status(status).send({ message, ok: false, status });

const idParam = (raw: string) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export const createReview = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.sub as string;

    const { success, data, error } = CreateReviewSchema.safeParse(req.body);
    if (!success) return bad(res, error.issues);

    const result = await createReviewService(userId, data);
    if (!result.ok) return res.status(400).send({ message: result.message, ok: false, status: 400 });
    return res.status(201).send({ message: result.message, ok: true, status: 201, data: result.data });
  } catch (error) {
    return fail(res, 500, "Error creating review");
  }
};

export const listProductReviews = async (req: Request, res: Response) => {
  try {
    const productId = idParam(req.params.productId as string);
    if (productId === null) return fail(res, 400, "Invalid product id");
    const query = ListReviewsQuerySchema.safeParse(req.query);
    if (!query.success) return bad(res, query.error.issues);

    const result = await listProductReviewsService(productId, query.data);
    if (!result.ok) return fail(res, 500, result.message);
    return res.status(200).send({ message: result.message, ok: true, status: 200, data: result.data });
  } catch (error) {
    return fail(res, 500, "Error fetching reviews");
  }
};

export const getMyReviewStatus = async (req: Request, res: Response) => {
  try {
    const productId = idParam(req.params.productId as string);
    if (productId === null) return fail(res, 400, "Invalid product id");
    const result = await getMyReviewStatusService(req.user?.sub as string, productId);
    if (!result.ok) return fail(res, result.status ?? 500, result.message);
    return res.status(200).send({ message: result.message, ok: true, status: 200, data: result.data });
  } catch (error) {
    return fail(res, 500, "Error reading the review status");
  }
};

export const listPendingReviewProducts = async (req: Request, res: Response) => {
  try {
    const result = await listPendingReviewProductsService(req.user?.sub as string);
    if (!result.ok) return fail(res, result.status ?? 500, result.message);
    return res.status(200).send({ message: result.message, ok: true, status: 200, data: result.data });
  } catch (error) {
    return fail(res, 500, "Error reading the products to review");
  }
};

export const updateReview = async (req: Request, res: Response) => {
  try {
    const id = idParam(req.params.id as string);
    if (id === null) return fail(res, 400, "Invalid review id");
    const parsed = UpdateReviewSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, parsed.error.issues);

    const result = await updateReviewService(req.user?.sub as string, id, parsed.data);
    if (!result.ok) return fail(res, result.status ?? 500, result.message);
    return res.status(200).send({ message: result.message, ok: true, status: 200, data: result.data });
  } catch (error) {
    return fail(res, 500, "Error updating the review");
  }
};

export const deleteReview = async (req: Request, res: Response) => {
  try {
    const id = idParam(req.params.id as string);
    if (id === null) return fail(res, 400, "Invalid review id");

    const result = await deleteReviewService(req.user?.sub as string, id);
    if (!result.ok) return fail(res, result.status ?? 500, result.message);
    return res.status(200).send({ message: result.message, ok: true, status: 200, data: null });
  } catch (error) {
    return fail(res, 500, "Error deleting the review");
  }
};
