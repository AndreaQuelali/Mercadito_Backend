import { Router } from "express";
import {
  createReview,
  deleteReview,
  getMyReviewStatus,
  listPendingReviewProducts,
  listProductReviews,
  updateReview,
} from "./reviews.controller";
import { validateSesionUser } from "../../middleware/userSesion.middleware";

const reviewRouter = Router();

// Public — paginated list with average and count
reviewRouter.get("/product/:productId", listProductReviews);
// Authenticated — can I review this product, and what did I write (before /:id routes)
reviewRouter.get("/product/:productId/mine", validateSesionUser, getMyReviewStatus);
// Authenticated — delivered products I have not reviewed yet
reviewRouter.get("/pending", validateSesionUser, listPendingReviewProducts);
reviewRouter.post("/", validateSesionUser, createReview);
// Author only
reviewRouter.patch("/:id", validateSesionUser, updateReview);
reviewRouter.delete("/:id", validateSesionUser, deleteReview);

export default reviewRouter;
