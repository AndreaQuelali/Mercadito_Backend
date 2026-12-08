import { checkUploadOwnership, markUploadsAttached } from "../uploads/uploads.service";
import { Request, Response } from "express";
import { ENV } from "../../config/env.config";
import {
  CreateSellerSchema,
  UpdateSellerSchema,
  UpdateSellerStatusSchema,
} from "./schemas/seller.schema";
import { SalesQuerySchema } from "./schemas/sales.schema";
import { NotificationSettingsSchema } from "./schemas/notificationSettings.schema";
import {
  createSellerService,
  deleteMySellerService,
  getMySellerService,
  getNotificationSettingsService,
  updateNotificationSettingsService,
  getSellerSalesService,
  listSellersService,
  updateMySellerService,
  updateSellerStatusService,
} from "./sellers.service";
import { generateAccessToken } from "../../tools/jwt.tool";
import { TERMS_VERSION } from "../../config/terms";
import prisma from "../../config/prisma";

export const createSeller = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.sub as string;
    const { success, data, error } = CreateSellerSchema.safeParse(req.body);
    if (!success) {
      return res.status(400).send({
        message: ENV.NODE_ENV === "development" ? error.issues : "Bad request",
        status: 400,
        ok: false,
      });
    }

    // An image of ours must be an upload of this same user (SPEC 14)
    const owned = await checkUploadOwnership(userId, [data.avatarUrl]);
    if (!owned.ok) return res.status(400).send({ message: owned.message, status: 400, ok: false });

    const result = await createSellerService(userId, data);
    if (result.ok) await markUploadsAttached([data.avatarUrl]);
    if (!result.ok) {
      const status =
        result.message.includes("already exists") ||
        result.message.includes("Admins cannot")
          ? result.message.includes("already exists")
            ? 409
            : 403
          : 400;
      return res.status(status).send({ message: result.message, status, ok: false });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return res.status(401).send({ message: "Unauthorized", status: 401, ok: false });
    }

    const token = generateAccessToken({
      sub: user.id,
      email: user.email,
      name: `${user.firstName} ${user.lastName}`,
      role: user.role,
      sellerId: result.data.id,
      terms: user.acceptedTermsVersion === TERMS_VERSION,
    });

    return res.status(201).send({
      message: result.message,
      status: 201,
      ok: true,
      data: result.data,
      token,
    });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error creating seller", status: 500, ok: false });
  }
};

export const getMySeller = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.sub as string;
    const result = await getMySellerService(userId);
    if (!result.ok) {
      return res.status(404).send({ message: result.message, status: 404, ok: false });
    }
    return res
      .status(200)
      .send({ message: result.message, status: 200, ok: true, data: result.data });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error fetching seller", status: 500, ok: false });
  }
};

export const updateMySeller = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.sub as string;
    const { success, data, error } = UpdateSellerSchema.safeParse(req.body);
    if (!success) {
      return res.status(400).send({
        message: ENV.NODE_ENV === "development" ? error.issues : "Bad request",
        status: 400,
        ok: false,
      });
    }

    const owned = await checkUploadOwnership(userId, [data.avatarUrl, data.paymentQrUrl]);
    if (!owned.ok) return res.status(400).send({ message: owned.message, status: 400, ok: false });

    const result = await updateMySellerService(userId, data);
    if (!result.ok) {
      return res.status(400).send({ message: result.message, status: 400, ok: false });
    }
    await markUploadsAttached([data.avatarUrl, data.paymentQrUrl]);
    return res
      .status(200)
      .send({ message: result.message, status: 200, ok: true, data: result.data });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error updating seller", status: 500, ok: false });
  }
};

export const deleteMySeller = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.sub as string;
    const result = await deleteMySellerService(userId);
    if (!result.ok) {
      const status = result.message.includes("products exist") ? 409 : 400;
      return res.status(status).send({ message: result.message, status, ok: false });
    }
    return res
      .status(200)
      .send({ message: result.message, status: 200, ok: true, data: result.data });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error deleting seller", status: 500, ok: false });
  }
};

export const listSellers = async (_req: Request, res: Response) => {
  try {
    const result = await listSellersService();
    if (!result.ok) {
      return res.status(400).send({ message: result.message, status: 400, ok: false });
    }
    return res
      .status(200)
      .send({ message: result.message, status: 200, ok: true, data: result.data });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error listing sellers", status: 500, ok: false });
  }
};

export const updateSellerStatus = async (req: Request, res: Response) => {
  try {
    const sellerId = req.params.id;
    const { success, data, error } = UpdateSellerStatusSchema.safeParse(req.body);
    if (!success) {
      return res.status(400).send({
        message: ENV.NODE_ENV === "development" ? error.issues : "Bad request",
        status: 400,
        ok: false,
      });
    }

    const result = await updateSellerStatusService(sellerId, data);
    if (!result.ok) {
      const status = result.message === "Seller not found" ? 404 : 400;
      return res.status(status).send({ message: result.message, status, ok: false });
    }
    return res
      .status(200)
      .send({ message: result.message, status: 200, ok: true, data: result.data });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error updating seller status", status: 500, ok: false });
  }
};

/** A plain end date means "through the end of that day" */
const toRangeEnd = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T23:59:59.999Z`) : new Date(value);

export const getSellerSales = async (req: Request, res: Response) => {
  try {
    const sellerId = req.user?.sellerId as string;

    const { success, data, error } = SalesQuerySchema.safeParse(req.query);
    if (!success) {
      return res.status(400).send({
        message: ENV.NODE_ENV === "development" ? error.issues : "Bad request",
        status: 400,
        ok: false,
      });
    }

    const from = data.from ? new Date(data.from) : undefined;
    const to = data.to ? toRangeEnd(data.to) : undefined;
    if (from && to && from > to) {
      return res
        .status(400)
        .send({ message: "`from` must not be after `to`", status: 400, ok: false });
    }

    const result = await getSellerSalesService(sellerId, { from, to, tz: data.tz });
    if (!result.ok) {
      return res.status(500).send({ message: result.message, status: 500, ok: false });
    }
    return res
      .status(200)
      .send({ message: result.message, status: 200, ok: true, data: result.data });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error fetching sales", status: 500, ok: false });
  }
};

export const getNotificationSettings = async (req: Request, res: Response) => {
  try {
    const sellerId = req.user?.sellerId as string;
    const result = await getNotificationSettingsService(sellerId);
    if (!result.ok) {
      const status = result.message === "Seller not found" ? 404 : 500;
      return res.status(status).send({ message: result.message, status, ok: false });
    }
    return res
      .status(200)
      .send({ message: result.message, status: 200, ok: true, data: result.data });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error fetching notification settings", status: 500, ok: false });
  }
};

export const updateNotificationSettings = async (req: Request, res: Response) => {
  try {
    const sellerId = req.user?.sellerId as string;

    const { success, data, error } = NotificationSettingsSchema.safeParse(req.body);
    if (!success) {
      return res.status(400).send({
        message: ENV.NODE_ENV === "development" ? error.issues : "Bad request",
        status: 400,
        ok: false,
      });
    }

    const result = await updateNotificationSettingsService(sellerId, data);
    if (!result.ok) {
      const status = result.message === "Seller not found" ? 404 : 500;
      return res.status(status).send({ message: result.message, status, ok: false });
    }
    return res
      .status(200)
      .send({ message: result.message, status: 200, ok: true, data: result.data });
  } catch (error) {
    return res
      .status(500)
      .send({ message: "Error updating notification settings", status: 500, ok: false });
  }
};
