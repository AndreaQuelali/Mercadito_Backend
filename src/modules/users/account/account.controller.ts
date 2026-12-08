import { Request, Response } from "express";
import * as z from "zod";
import { ENV } from "../../../config/env.config";
import {
  AccountResult,
  acceptTermsService,
  changePasswordService,
  confirmEmailChangeService,
  deleteAccountService,
  requestEmailChangeService,
  updateMyProfileService,
} from "./account.service";
import {
  AcceptTermsSchema,
  ChangeEmailSchema,
  ChangePasswordSchema,
  ConfirmEmailSchema,
  DeleteAccountSchema,
  UpdateProfileSchema,
} from "./account.schemas";

const send = (res: Response, result: AccountResult) => {
  if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
  res.status(result.status).send({
    message: result.message,
    status: result.status,
    ok: result.ok,
    ...(result.data !== undefined ? { data: result.data } : {}),
  });
};

/** Parses the body, runs the service and always answers; unexpected errors become a 500 */
function handler<S extends z.ZodType>(schema: S, run: (userId: string, body: z.infer<S>) => Promise<AccountResult>) {
  return async (req: Request, res: Response) => {
    try {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).send({
          message: ENV.NODE_ENV === "development" ? parsed.error.issues : "Bad request",
          status: 400,
          ok: false,
        });
      }
      send(res, await run(req.user.sub as string, parsed.data));
    } catch (error) {
      console.error("[account] unexpected error", error);
      res.status(500).send({ message: "Internal server error", status: 500, ok: false });
    }
  };
}

export const updateMyProfile = handler(UpdateProfileSchema, (id, body) => updateMyProfileService(id, body));
export const changePassword = handler(ChangePasswordSchema, (id, body) => changePasswordService(id, body));
export const requestEmailChange = handler(ChangeEmailSchema, (id, body) => requestEmailChangeService(id, body));
export const confirmEmailChange = handler(ConfirmEmailSchema, (id, body) => confirmEmailChangeService(id, body.token));
export const acceptTerms = handler(AcceptTermsSchema, (id) => acceptTermsService(id));
export const deleteMyAccount = handler(DeleteAccountSchema, (id, body) => deleteAccountService(id, body.password));
