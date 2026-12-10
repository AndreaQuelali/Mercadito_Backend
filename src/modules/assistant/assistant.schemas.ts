import * as z from "zod";

export const SendMessageSchema = z.object({
  conversationId: z.uuid().optional(),
  message: z.string().trim().min(1, "message is required").max(1000, "message must be at most 1000 characters"),
});

/** Text to read aloud (SPEC 24). pendingActions makes the server add the fixed "confirm on screen" phrase */
export const SpeakSchema = z.object({
  text: z.string().trim().min(1, "text is required").max(1500, "text must be at most 1500 characters"),
  pendingActions: z.boolean().optional(),
});

export const ActionIdParamsSchema = z.object({ id: z.uuid() });

export const ConversationIdParamsSchema = z.object({ id: z.uuid() });

export type SendMessageInput = z.infer<typeof SendMessageSchema>;
