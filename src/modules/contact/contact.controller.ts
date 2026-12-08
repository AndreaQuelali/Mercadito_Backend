import { Request, Response } from "express";
import { ENV } from "../../config/env.config";
import { enqueueMail } from "../../tools/mailQueue.tool";
import { checkRateLimit } from "../search/searchRateLimit";
import { ContactSchema } from "./contact.schema";

const HOUR = 3600;

const fail = (res: Response, status: number, message: string) =>
  res.status(status).send({ message, status, ok: false });

/**
 * Contact form (SPEC 21). Public, limited per IP and hour. The message is only mailed to the team:
 * it is not stored, and the finished mail job is removed from the queue.
 */
export const sendContact = async (req: Request, res: Response) => {
  try {
    const parsed = ContactSchema.safeParse(req.body);
    if (!parsed.success) {
      return fail(res, 400, ENV.NODE_ENV === "development" ? JSON.stringify(parsed.error.issues) : "Bad request");
    }

    const limit = await checkRateLimit(`contact-rate:ip:${req.ip}`, ENV.CONTACT_RATE_LIMIT_PER_HOUR, undefined, HOUR);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfter));
      return fail(res, 429, "Too many messages, try again later");
    }

    const { name, email, subject, message } = parsed.data;
    await enqueueMail(
      {
        to: ENV.CONTACT_EMAIL,
        subject: `[Contacto] ${subject}`,
        // Plain text only: whatever the visitor typed is never interpreted as HTML
        text: [`De: ${name} <${email}>`, "", message].join("\n"),
        replyTo: email,
      },
      { attempts: 3, removeOnComplete: true, removeOnFail: { age: 24 * HOUR } }
    );
    return res.status(204).end();
  } catch (error) {
    console.error("[contact] could not send the message", error);
    return fail(res, 500, "Error sending the message");
  }
};
