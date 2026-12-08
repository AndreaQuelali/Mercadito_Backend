import * as z from "zod";

const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
/** One line: a line break in a name or subject could inject mail headers */
const oneLine = (min: number, max: number) =>
  z.string().trim().min(min).max(max).regex(/^[^\r\n]*$/);

export const ContactSchema = z.object({
  name: oneLine(1, 100),
  email: z.string().trim().max(150).regex(emailRegex),
  subject: oneLine(3, 150),
  message: z.string().trim().min(10).max(3000),
});

export type ContactInput = z.infer<typeof ContactSchema>;
