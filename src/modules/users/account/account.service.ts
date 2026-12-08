import crypto from "crypto";
import { OrderStatus, UserRole } from "@prisma/client";
import prisma from "../../../config/prisma";
import { ENV } from "../../../config/env.config";
import { securePass, validatePassHash } from "../../../tools/crypto.tool";
import { generateAccessToken } from "../../../tools/jwt.tool";
import { enqueueMail } from "../../../tools/mailQueue.tool";
import { buildEmailChangeEmail } from "../../../tools/mailTemplates.tool";
import { revokeUserSessions } from "../../../tools/refreshToken.tool";
import { getStorage } from "../../uploads/storage";
import { thumbKeyOf } from "../../uploads/uploads.service";
import { TERMS_VERSION } from "../../../config/terms";
import { clearAttempts, lockedForSeconds, registerFailedAttempt } from "./passwordAttempts";

export interface AccountResult<T = unknown> {
  ok: boolean;
  status: number;
  message: string;
  data?: T;
  /** Seconds to wait (429) */
  retryAfter?: number;
}

const fail = (status: number, message: string, extra: Partial<AccountResult> = {}): AccountResult => ({
  ok: false,
  status,
  message,
  ...extra,
});

export const DELETED_NAME = "Usuario eliminado";
const PENDING_ORDER_STATUSES: OrderStatus[] = ["pending", "paid", "confirmed", "shipped"];

const accountSelect = {
  id: true,
  firstName: true,
  lastName: true,
  phoneNumber: true,
  phoneCountryCode: true,
  country: true,
  city: true,
  email: true,
  pendingEmail: true,
  role: true,
  createdAt: true,
  updatedAt: true,
} as const;

const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

/** New access token: the name and email claims change with the profile, and the seller id stays */
async function freshToken(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { seller: { select: { id: true } } } });
  if (!user) return null;
  return generateAccessToken({
    email: user.email,
    name: `${user.firstName} ${user.lastName}`,
    sub: user.id,
    role: user.role,
    sellerId: user.seller?.id ?? null,
    terms: user.acceptedTermsVersion === TERMS_VERSION,
  });
}

/**
 * Checks the current password with the per-user attempt limit.
 * Returns a refusal (429 locked, 403 wrong, 401 gone) or null when the password is right.
 */
async function verifyCurrentPassword(userId: string, password: string) {
  const wait = await lockedForSeconds(userId);
  if (wait > 0) return { refusal: fail(429, "Too many wrong attempts, try again later", { retryAfter: wait }) };

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.deletedAt) return { refusal: fail(401, "Unauthorized") };

  if (!(await validatePassHash(password, user.password))) {
    await registerFailedAttempt(userId);
    return { refusal: fail(403, "Current password is incorrect") };
  }
  await clearAttempts(userId);
  return { user };
}

export async function updateMyProfileService(
  userId: string,
  payload: Record<string, string | undefined>
): Promise<AccountResult> {
  try {
    const user = await prisma.user.update({ where: { id: userId }, data: payload, select: accountSelect });
    const token = await freshToken(userId);
    return { ok: true, status: 200, message: "Profile updated", data: { ...user, token } };
  } catch (error) {
    if ((error as { code?: string })?.code === "P2025") return fail(404, "User not found");
    console.error("[account] update profile", error);
    return fail(500, "Error updating profile");
  }
}

/** For people who registered before the terms existed, or when the texts changed */
export async function acceptTermsService(userId: string): Promise<AccountResult> {
  try {
    await prisma.user.update({
      where: { id: userId },
      data: { acceptedTermsAt: new Date(), acceptedTermsVersion: TERMS_VERSION },
    });
    return { ok: true, status: 200, message: "Terms accepted", data: { token: await freshToken(userId), version: TERMS_VERSION } };
  } catch (error) {
    if ((error as { code?: string })?.code === "P2025") return fail(404, "User not found");
    console.error("[account] accept terms", error);
    return fail(500, "Error saving the acceptance");
  }
}

export async function changePasswordService(
  userId: string,
  input: { currentPassword: string; newPassword: string; refreshToken?: string }
): Promise<AccountResult> {
  try {
    const check = await verifyCurrentPassword(userId, input.currentPassword);
    if (check.refusal) return check.refusal;
    if (input.newPassword === input.currentPassword) {
      return fail(400, "The new password must be different from the current one");
    }

    const hash = await securePass(input.newPassword);
    if (hash === undefined) throw new Error("Error hashing password");
    await prisma.user.update({ where: { id: userId }, data: { password: hash } });

    // The other devices must log in again with the new password
    await revokeUserSessions(userId, input.refreshToken);
    return { ok: true, status: 200, message: "Password updated" };
  } catch (error) {
    console.error("[account] change password", error);
    return fail(500, "Error changing the password");
  }
}

export async function requestEmailChangeService(
  userId: string,
  input: { newEmail: string; password: string }
): Promise<AccountResult> {
  try {
    const check = await verifyCurrentPassword(userId, input.password);
    if (check.refusal) return check.refusal;
    if (input.newEmail === check.user.email.toLowerCase()) return fail(400, "That is already your email");

    const taken = await prisma.user.findUnique({ where: { email: input.newEmail } });
    if (taken) return fail(409, "Email is already in use");

    const token = crypto.randomBytes(32).toString("hex");
    const expires = new Date(Date.now() + ENV.EMAIL_CHANGE_TTL_MINUTES * 60_000);
    await prisma.user.update({
      where: { id: userId },
      data: { pendingEmail: input.newEmail, emailChangeTokenHash: hashToken(token), emailChangeExpiresAt: expires },
    });

    const mail = buildEmailChangeEmail(`${ENV.APP_URL}/account/confirm-email?token=${token}`, ENV.EMAIL_CHANGE_TTL_MINUTES);
    await enqueueMail({ to: input.newEmail, subject: mail.subject, text: mail.text, html: mail.html });

    return { ok: true, status: 200, message: "Check your new email to confirm the change", data: { pendingEmail: input.newEmail } };
  } catch (error) {
    console.error("[account] request email change", error);
    return fail(500, "Error requesting the email change");
  }
}

export async function confirmEmailChangeService(userId: string, token: string): Promise<AccountResult> {
  try {
    const user = await prisma.user.findFirst({ where: { id: userId, emailChangeTokenHash: hashToken(token) } });
    if (!user || !user.pendingEmail || !user.emailChangeExpiresAt || user.emailChangeExpiresAt < new Date()) {
      return fail(400, "Invalid or expired link");
    }

    const taken = await prisma.user.findFirst({ where: { email: user.pendingEmail, NOT: { id: userId } } });
    const cleared = { pendingEmail: null, emailChangeTokenHash: null, emailChangeExpiresAt: null };
    if (taken) {
      await prisma.user.update({ where: { id: userId }, data: cleared });
      return fail(409, "Email is already in use");
    }

    // One use: the token is cleared in the same write that changes the email
    const updated = await prisma.user.update({
      where: { id: userId },
      data: { email: user.pendingEmail, ...cleared },
      select: accountSelect,
    });
    return { ok: true, status: 200, message: "Email updated", data: { ...updated, token: await freshToken(userId) } };
  } catch (error) {
    console.error("[account] confirm email change", error);
    return fail(500, "Error confirming the email");
  }
}

/** What stops a seller from leaving: orders in progress and products still on sale */
async function sellerBlockers(userId: string): Promise<string[]> {
  const seller = await prisma.seller.findUnique({ where: { userId }, select: { id: true } });
  if (!seller) return [];
  const [pendingOrders, productsOnSale] = await Promise.all([
    prisma.order.count({ where: { sellerId: seller.id, status: { in: PENDING_ORDER_STATUSES } } }),
    prisma.product.count({ where: { sellerId: seller.id, stock: { gt: 0 } } }),
  ]);
  const missing: string[] = [];
  if (pendingOrders > 0) missing.push(`${pendingOrders} pending order(s): deliver or cancel them`);
  if (productsOnSale > 0) missing.push(`${productsOnSale} product(s) still on sale: set their stock to 0 or delete them`);
  return missing;
}

export async function deleteAccountService(userId: string, password: string): Promise<AccountResult> {
  try {
    const check = await verifyCurrentPassword(userId, password);
    if (check.refusal) return check.refusal;
    if (check.user.role === UserRole.admin) return fail(400, "An admin account cannot be deleted here");

    const missing = await sellerBlockers(userId);
    if (missing.length > 0) {
      return fail(400, `Close your store first. Missing: ${missing.join("; ")}`, { data: { missing } });
    }

    const randomPassword = await securePass(crypto.randomBytes(32).toString("hex"));
    if (randomPassword === undefined) throw new Error("Error hashing password");
    const uploads = await prisma.upload.findMany({ where: { userId }, select: { key: true } });

    await prisma.$transaction(async (tx) => {
      // The row stays (orders and reviews point at it) but holds no personal data
      await tx.user.update({
        where: { id: userId },
        data: {
          firstName: DELETED_NAME,
          lastName: "",
          email: `deleted-${userId}@deleted.invalid`,
          phoneNumber: "",
          phoneCountryCode: "",
          country: "",
          city: "",
          password: randomPassword,
          pendingEmail: null,
          emailChangeTokenHash: null,
          emailChangeExpiresAt: null,
          deletedAt: new Date(),
        },
      });
      await tx.order.updateMany({
        where: { userId },
        data: { address: null, addressRef: null, contactPhone: "", note: null },
      });
      await tx.cartItem.deleteMany({ where: { cart: { userId } } });
      await tx.cart.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { userId } });
      await tx.upload.deleteMany({ where: { userId } });
      await tx.seller.updateMany({
        where: { userId },
        data: {
          businessName: "Puesto eliminado",
          description: null,
          avatarUrl: null,
          location: null,
          paymentQrUrl: null,
          paymentInstructions: null,
          status: "suspended",
        },
      });
    });

    await revokeUserSessions(userId);
    // The files go after the commit: a failure here leaves orphan files, never personal data in the database
    const storage = getStorage();
    for (const { key } of uploads) {
      try {
        await storage.delete(key);
        await storage.delete(thumbKeyOf(key));
      } catch (error) {
        console.error(`[account] could not delete the file ${key}`, error);
      }
    }
    return { ok: true, status: 200, message: "Account deleted" };
  } catch (error) {
    console.error("[account] delete account", error);
    return fail(500, "Error deleting the account");
  }
}
