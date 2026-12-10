import express, { NextFunction, Request, Response } from "express";
import { ENV } from "../../config/env.config";
import { AssistantError } from "./assistant.types";
import { ActionIdParamsSchema, ConversationIdParamsSchema, SendMessageSchema, SpeakSchema } from "./assistant.schemas";
import { checkAssistantRateLimit } from "./assistantRateLimit";
import { checkAssistantBudget } from "./assistantBudget";
import { confirmAction, rejectAction } from "./actions.service";
import { llmEnabled, llmModelName } from "./llm";
import { assistant, backend, kv } from "./runtime";
import {
  VoiceError,
  buildSpeechText,
  getSpeechClient,
  MIN_TRANSCRIPT_LENGTH,
  normalizeAudioType,
  voiceEnabled,
  wavDurationSeconds,
} from "./voice";
import { DAILY_LIMIT_MESSAGE, VoiceKind, checkVoiceDaily, checkVoiceRateLimit, recordVoiceUsage } from "./voiceLimits";

const fail = (res: Response, status: number, message: unknown) =>
  res.status(status).send({ message, status, ok: false });

const badRequest = (res: Response, issues: unknown) =>
  fail(res, 400, ENV.NODE_ENV === "development" ? issues : "Bad request");

/** Known failures keep their status; anything else is a 500 that does not leak details */
function handleError(res: Response, error: unknown, what: string) {
  if (error instanceof AssistantError) return fail(res, error.status, error.message);
  console.error(`[assistant] unexpected error ${what}`, error);
  return fail(res, 500, `Error ${what}`);
}

export const getStatus = (_req: Request, res: Response) => {
  res.status(200).send({
    message: "Assistant status",
    status: 200,
    ok: true,
    data: { enabled: llmEnabled(), model: llmModelName(), voice: { stt: voiceEnabled(), tts: voiceEnabled() } },
  });
};

export const sendMessage = async (req: Request, res: Response) => {
  try {
    const parsed = SendMessageSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(res, parsed.error.issues);

    const userId = req.user?.sub as string | undefined;
    if (!userId) return fail(res, 401, "Unauthorized");

    if (!llmEnabled()) return fail(res, 503, "El asistente está desactivado.");

    const limit = await checkAssistantRateLimit(userId, kv);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfter));
      return fail(res, 429, "Too many messages, try again later");
    }

    const budget = await checkAssistantBudget(userId, kv);
    if (!budget.allowed) return fail(res, 429, budget.message);

    const data = await assistant.sendMessage(userId, parsed.data);
    return res.status(200).send({ message: "Assistant reply", status: 200, ok: true, data });
  } catch (error) {
    return handleError(res, error, "sending the message");
  }
};

export const confirm = async (req: Request, res: Response) => {
  try {
    const params = ActionIdParamsSchema.safeParse(req.params);
    if (!params.success) return fail(res, 404, "Acción no encontrada o vencida");
    const userId = req.user?.sub as string | undefined;
    if (!userId) return fail(res, 401, "Unauthorized");

    const data = await confirmAction({ kv, backend }, userId, params.data.id);
    return res.status(200).send({ message: "Action confirmed", status: 200, ok: true, data });
  } catch (error) {
    return handleError(res, error, "confirming the action");
  }
};

export const reject = async (req: Request, res: Response) => {
  try {
    const params = ActionIdParamsSchema.safeParse(req.params);
    if (!params.success) return fail(res, 404, "Acción no encontrada o vencida");
    const userId = req.user?.sub as string | undefined;
    if (!userId) return fail(res, 401, "Unauthorized");

    const data = await rejectAction({ kv, backend }, userId, params.data.id);
    return res.status(200).send({ message: "Action rejected", status: 200, ok: true, data });
  } catch (error) {
    return handleError(res, error, "rejecting the action");
  }
};

export const getConversation = async (req: Request, res: Response) => {
  try {
    const params = ConversationIdParamsSchema.safeParse(req.params);
    if (!params.success) return fail(res, 404, "Conversación no encontrada");
    const userId = req.user?.sub as string | undefined;
    if (!userId) return fail(res, 401, "Unauthorized");

    const data = await assistant.getConversation(userId, params.data.id);
    return res.status(200).send({ message: "Conversation", status: 200, ok: true, data });
  } catch (error) {
    return handleError(res, error, "reading the conversation");
  }
};

// ---------- Voice (SPEC 24) ----------

/** Tolerance, in seconds, between the browser's stopwatch and the real length of the recording */
const DURATION_TOLERANCE_SECONDS = 1;

/** Voice disabled -> 503; per-minute and daily limits -> 429 with Retry-After. Runs before the body is read. */
const voiceGate = (kind: VoiceKind) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.sub as string | undefined;
    if (!userId) return fail(res, 401, "Unauthorized");
    if (!voiceEnabled()) return fail(res, 503, "La voz está desactivada.");

    const limit = await checkVoiceRateLimit(userId, kind, kv);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfter));
      return fail(res, 429, "Too many voice requests, try again later");
    }
    const daily = await checkVoiceDaily(userId, kind, kv);
    if (!daily.allowed) {
      res.setHeader("Retry-After", String(daily.retryAfter));
      return fail(res, 429, DAILY_LIMIT_MESSAGE);
    }
    return next();
  } catch (error) {
    return handleError(res, error, "checking the voice limits");
  }
};

export const transcribeGate = voiceGate("stt");
export const speakGate = voiceGate("tts");

/** Reads the audio as a Buffer (memory only, never a file). Wrong type -> 400, over the size limit -> 413 */
export const readAudioBody = (req: Request, res: Response, next: NextFunction) => {
  if (!normalizeAudioType(req.headers["content-type"])) return fail(res, 400, "Tipo de audio no permitido");
  express.raw({ type: () => true, limit: ENV.VOICE_MAX_AUDIO_BYTES })(req, res, (error?: unknown) => {
    if ((error as { type?: string } | undefined)?.type === "entity.too.large") {
      return fail(res, 413, "El audio es demasiado grande");
    }
    if (error) return fail(res, 400, "Audio inválido");
    return next();
  });
};

const voiceFailure = (res: Response, error: unknown, what: string) => {
  if (error instanceof VoiceError) {
    // Only the code: provider messages are not logged in case they echo the request
    console.error(`[assistant] voice provider failed ${what}: ${error.code}`);
    return fail(res, 503, "La voz no está disponible por ahora.");
  }
  return handleError(res, error, what);
};

export const transcribe = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.sub as string | undefined;
    if (!userId) return fail(res, 401, "Unauthorized");

    const audio = req.body as unknown;
    const mimeType = normalizeAudioType(req.headers["content-type"]);
    if (!mimeType || !Buffer.isBuffer(audio) || audio.length === 0) return fail(res, 400, "Audio vacío o tipo no permitido");

    // Real length for WAV; for the other formats the length the browser measured. Unknown: charged as the maximum
    const max = ENV.VOICE_MAX_AUDIO_SECONDS;
    const header = Number(req.headers["x-audio-duration"]);
    const declared = mimeType === "audio/wav" ? wavDurationSeconds(audio) : Number.isFinite(header) && header > 0 ? header : null;
    if (declared !== null && declared > max + DURATION_TOLERANCE_SECONDS) return fail(res, 400, `El audio dura más de ${max} segundos`);
    const seconds = declared === null ? max : Math.min(declared, max);

    const text = (await getSpeechClient().transcribe(audio, mimeType)).trim();
    await recordVoiceUsage(userId, "stt", seconds, kv);
    return res.status(200).send({
      message: "Transcription",
      status: 200,
      ok: true,
      data: { text: text.length < MIN_TRANSCRIPT_LENGTH ? "" : text },
    });
  } catch (error) {
    return voiceFailure(res, error, "transcribing the audio");
  }
};

export const speak = async (req: Request, res: Response) => {
  try {
    const parsed = SpeakSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(res, parsed.error.issues);
    const userId = req.user?.sub as string | undefined;
    if (!userId) return fail(res, 401, "Unauthorized");

    const text = buildSpeechText(parsed.data.text, parsed.data.pendingActions === true);
    if (!text) return fail(res, 400, "No hay texto para leer");

    const audio = await getSpeechClient().synthesize(text);
    await recordVoiceUsage(userId, "tts", text.length, kv);
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).type("audio/mpeg").send(audio);
  } catch (error) {
    return voiceFailure(res, error, "synthesizing the audio");
  }
};
