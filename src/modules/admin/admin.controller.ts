import { Request, Response } from "express";
import type { ZodType } from "zod";
import { ENV } from "../../config/env.config";
import {
  AuditQuerySchema,
  DeleteReviewSchema,
  ListProductsQuerySchema,
  ListUsersQuerySchema,
  ProductVisibilitySchema,
  UserStatusSchema,
} from "./admin.schemas";
import {
  AdminResult,
  deleteReviewService,
  getUserService,
  listAuditService,
  listProductsService,
  listUsersService,
  setProductVisibilityService,
  setUserStatusService,
} from "./admin.service";

function parse<T>(schema: ZodType<T>, input: unknown, res: Response): T | null {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  res.status(400).send({
    message: ENV.NODE_ENV === "development" ? parsed.error.issues : "Bad request",
    status: 400,
    ok: false,
  });
  return null;
}

function reply(res: Response, result: AdminResult) {
  if (!result.ok) return res.status(result.status).send({ message: result.message, status: result.status, ok: false });
  return res.status(200).send({ message: result.message, status: 200, ok: true, data: result.data });
}

const adminId = (req: Request) => req.user?.sub as string;
const intParam = (value: string) => (/^\d+$/.test(value) ? Number(value) : null);

export const listUsers = async (req: Request, res: Response) => {
  const query = parse(ListUsersQuerySchema, req.query, res);
  if (query) reply(res, await listUsersService(query));
};

export const getUser = async (req: Request, res: Response) => {
  reply(res, await getUserService(String(req.params.id)));
};

export const setUserStatus = async (req: Request, res: Response) => {
  const body = parse(UserStatusSchema, req.body, res);
  if (body) reply(res, await setUserStatusService(adminId(req), String(req.params.id), body));
};

export const listProducts = async (req: Request, res: Response) => {
  const query = parse(ListProductsQuerySchema, req.query, res);
  if (query) reply(res, await listProductsService(query));
};

export const setProductVisibility = async (req: Request, res: Response) => {
  const id = intParam(String(req.params.id));
  if (id === null) return res.status(400).send({ message: "Invalid product id", status: 400, ok: false });
  const body = parse(ProductVisibilitySchema, req.body, res);
  if (body) reply(res, await setProductVisibilityService(adminId(req), id, body));
};

export const deleteReview = async (req: Request, res: Response) => {
  const id = intParam(String(req.params.id));
  if (id === null) return res.status(400).send({ message: "Invalid review id", status: 400, ok: false });
  const body = parse(DeleteReviewSchema, req.body, res);
  if (body) reply(res, await deleteReviewService(adminId(req), id, body.reason));
};

export const listAudit = async (req: Request, res: Response) => {
  const query = parse(AuditQuerySchema, req.query, res);
  if (query) reply(res, await listAuditService(query.page));
};
