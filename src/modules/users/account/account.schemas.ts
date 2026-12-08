import * as z from "zod";

const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
/** Same rule as the registration (SPEC 04): >= 8, 1 uppercase, 1 digit, 1 symbol */
const passwordPolicyRegex = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,150}$/;

const newPassword = z.string().min(8).max(150).regex(passwordPolicyRegex);
const currentPassword = z.string().min(1).max(150);

export const UpdateProfileSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    phoneCountryCode: z.string().trim().max(6),
    // Empty clears the phone; otherwise the same 6-20 characters as the registration
    phoneNumber: z.string().trim().max(20).refine((v) => v === "" || v.length >= 6),
    country: z.string().trim().max(100),
    city: z.string().trim().max(100),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Send at least one field" });

export const ChangePasswordSchema = z.object({
  currentPassword,
  newPassword,
  /** The refresh token of this device: its session stays open, the others are closed */
  refreshToken: z.string().min(10).optional(),
});

export const ChangeEmailSchema = z.object({
  newEmail: z.string().trim().toLowerCase().regex(emailRegex).max(150),
  password: currentPassword,
});

export const ConfirmEmailSchema = z.object({ token: z.string().min(10).max(200) });

export const AcceptTermsSchema = z.object({ acceptTerms: z.literal(true) });

export const DeleteAccountSchema = z.object({ password: currentPassword });
