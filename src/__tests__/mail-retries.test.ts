import { describe, it, expect, vi, beforeEach } from "vitest";

const bull = vi.hoisted(() => ({
  queueArgs: [] as unknown[][],
  processors: [] as ((job: unknown) => Promise<void>)[],
}));
vi.mock("bullmq", () => ({
  Queue: vi.fn(function (this: unknown, ...args: unknown[]) {
    bull.queueArgs.push(args);
    return { add: vi.fn() };
  }),
  Worker: vi.fn(function (_name: string, processor: (job: unknown) => Promise<void>) {
    bull.processors.push(processor);
    return { on: vi.fn() };
  }),
}));
vi.mock("ioredis", () => ({ default: vi.fn(function () { return {}; }) }));
const smtp = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("nodemailer", () => ({ createTransport: vi.fn(() => smtp), default: { createTransport: vi.fn(() => smtp) } }));

process.env.SMTP_HOST = "smtp.example.com";

import { MAIL_JOB_DEFAULTS, initMailWorker } from "../tools/mailQueue.tool";

describe("mail delivery survives a failing provider (SPEC 16)", () => {
  beforeEach(() => smtp.sendMail.mockReset());

  it("every mail job is retried with exponential backoff by default", () => {
    expect(bull.queueArgs[0][1]).toMatchObject({ defaultJobOptions: MAIL_JOB_DEFAULTS });
    expect(MAIL_JOB_DEFAULTS.attempts).toBeGreaterThanOrEqual(5);
    expect(MAIL_JOB_DEFAULTS.backoff).toEqual({ type: "exponential", delay: 10_000 });
  });

  it("the worker throws when the provider fails, so the queue retries (nobody is told)", async () => {
    initMailWorker();
    const process = bull.processors[0];
    smtp.sendMail.mockRejectedValueOnce(new Error("provider down"));

    await expect(process({ id: "1", data: { to: "a@b.c", subject: "s", text: "t" } })).rejects.toThrow("provider down");

    smtp.sendMail.mockResolvedValueOnce({});
    await expect(process({ id: "1", data: { to: "a@b.c", subject: "s", text: "t" } })).resolves.toBeUndefined();
    expect(smtp.sendMail).toHaveBeenCalledTimes(2);
  });
});
