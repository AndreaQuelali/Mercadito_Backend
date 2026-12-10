import { Queue, Worker, JobsOptions, Job } from "bullmq";
import IORedis from "ioredis";
import { ENV } from "../config/env.config";

export type MailJobPayload = {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  /** Where an answer goes (the contact form sets the visitor's address) */
  replyTo?: string;
};

const connection = new IORedis({
  host: ENV.REDIS_HOST,
  port: Number(ENV.REDIS_PORT),
  maxRetriesPerRequest: null,
});

/**
 * A failing provider must never reach the person (SPEC 16): the job is retried with growing
 * waits (10 s, 20 s, 40 s, 80 s) and only then kept as failed for inspection.
 */
export const MAIL_JOB_DEFAULTS: JobsOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 10_000 },
  removeOnComplete: true,
  removeOnFail: { age: 7 * 24 * 60 * 60 },
};

export const mailQueue = new Queue<MailJobPayload>("mailQueue", { connection, defaultJobOptions: MAIL_JOB_DEFAULTS });

export function enqueueMail(payload: MailJobPayload, opts?: JobsOptions) {
  return mailQueue.add("send", payload, opts);
}

export function initMailWorker() {
  const worker = new Worker<MailJobPayload>(
    "mailQueue",
    async (job: Job<MailJobPayload>) => {
      const { to, subject, html, text, replyTo } = job.data;

      // Use nodemailer when SMTP is configured; fall back to console log in dev
      if (ENV.SMTP_HOST) {
        const nodemailer = await import("nodemailer");
        const hasAuth = Boolean(ENV.SMTP_USER && ENV.SMTP_PASS);
        const isLocalSmtp =
          ENV.SMTP_HOST === "localhost" ||
          ENV.SMTP_HOST === "127.0.0.1" ||
          ENV.SMTP_HOST === "mailpit";
        const transporter = nodemailer.createTransport({
          host: ENV.SMTP_HOST,
          port: ENV.SMTP_PORT,
          secure: ENV.SMTP_PORT === 465,
          // Mailpit uses plain SMTP / self-signed STARTTLS in local Docker
          ...(isLocalSmtp
            ? {
                ignoreTLS: true,
                tls: { rejectUnauthorized: false },
              }
            : {}),
          ...(hasAuth
            ? {
                auth: {
                  user: ENV.SMTP_USER,
                  pass: ENV.SMTP_PASS,
                },
              }
            : {}),
        });

        await transporter.sendMail({
          from: ENV.SMTP_FROM,
          to,
          subject,
          text,
          html,
          ...(replyTo ? { replyTo } : {}),
        });

        console.log(`[mail:worker] email sent to=${to} subject="${subject}"`);
      } else {
        // Development fallback — log the email content instead of sending
        console.log(
          `[mail:worker] (DEV — no SMTP configured) to=${to} subject="${subject}" text=${text?.slice(0, 120)}`
        );
      }
    },
    { connection }
  );

  worker.on("completed", (job: Job) => {
    console.log(`[mail:worker] job ${job.id} completed`);
  });
  worker.on("failed", (job: Job | undefined, err: Error) => {
    console.error(`[mail:worker] job ${job?.id} failed`, err);
  });

  return worker;
}
