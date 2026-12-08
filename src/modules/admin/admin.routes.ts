import { NextFunction, Request, Response, Router } from "express";
import prisma from "../../config/prisma";
import { validateSesionUser } from "../../middleware/userSesion.middleware";
import {
  deleteReview,
  getUser,
  listAudit,
  listProducts,
  listUsers,
  setProductVisibility,
  setUserStatus,
} from "./admin.controller";

/** Admin only. The role is read from the database, not from the token, so a demoted admin loses access at once. */
export const requireAdmin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user?.sub }, select: { role: true, status: true } });
    if (!user || user.role !== "admin" || user.status !== "active") {
      return res.status(403).send({ message: "Forbidden", status: 403, ok: false });
    }
    next();
  } catch {
    return res.status(500).send({ message: "Error checking permissions", status: 500, ok: false });
  }
};

const adminRouter = Router();
adminRouter.use(validateSesionUser, requireAdmin);

adminRouter.get("/users", listUsers);
adminRouter.get("/users/:id", getUser);
adminRouter.patch("/users/:id/status", setUserStatus);
adminRouter.get("/products", listProducts);
adminRouter.patch("/products/:id/visibility", setProductVisibility);
adminRouter.delete("/reviews/:id", deleteReview);
adminRouter.get("/audit", listAudit);

export default adminRouter;
