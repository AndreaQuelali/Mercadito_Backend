import * as z from "zod";

/** A plain date (YYYY-MM-DD, UTC) or a full ISO 8601 datetime with offset */
const dateOrDatetime = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/.test(tz);
  } catch {
    return false;
  }
};

export const SalesQuerySchema = z.object({
  from: dateOrDatetime.optional().describe("Start of the range, inclusive (default: no lower bound)"),
  to: dateOrDatetime
    .optional()
    .describe("End of the range, inclusive. A plain date includes that whole day (default: no upper bound)"),
  tz: z
    .string()
    .refine(isTimeZone, "Unknown time zone")
    .optional()
    .describe("IANA time zone used to group the series by day (default: America/La_Paz)"),
});

export type SalesQuery = z.infer<typeof SalesQuerySchema>;
