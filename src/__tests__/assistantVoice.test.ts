import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";

// In-memory stores only: these tests never open a connection nor reach OpenAI
vi.mock("../config/prisma", () => ({ default: {}, prisma: {} }));
const runtime = vi.hoisted(() => ({ kv: null as any, backend: null as any, assistant: null as any }));
vi.mock("../modules/assistant/runtime", () => runtime);

import { ENV } from "../config/env.config";
import { createMemoryKv } from "../modules/assistant/kv";
import { createMemoryBackend } from "../modules/assistant/memoryBackend";
import { createAssistantService } from "../modules/assistant/assistant.service";
import { checkAssistantRateLimit } from "../modules/assistant/assistantRateLimit";
import { checkVoiceDaily, checkVoiceRateLimit, recordVoiceUsage, secondsUntilTomorrow } from "../modules/assistant/voiceLimits";
import {
  CONFIRM_ON_SCREEN_PHRASE,
  SILENT_MP3,
  buildSpeechText,
  cleanTextForSpeech,
  createFakeSpeechClient,
  createOpenAiSpeechClient,
  normalizeAudioType,
  wavDurationSeconds,
  VoiceError,
  getSpeechClient,
} from "../modules/assistant/voice";
import assistantRouter from "../modules/assistant/assistant.routes";

const wav = (seconds: number): Buffer => {
  const byteRate = 8000; // 8 kHz, 8-bit mono: keeps 40 s under the 1 MB limit
  const data = Math.round(seconds * byteRate);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data, 40);
  return Buffer.concat([header, Buffer.alloc(data)]);
};

describe("cleanTextForSpeech", () => {
  it("removes Markdown, links, code and emojis so nothing is read as symbols", () => {
    const out = cleanTextForSpeech("## Resultado\n**Tomate** a [Bs 12.50](https://x.com/p/1) 🍅\n- Pan\n- `Queso`");
    expect(out).not.toMatch(/[*#`\[\]()]|https?:|🍅/);
    expect(out).toContain("Tomate a Bs 12.50");
    expect(out).toContain("Pan");
    expect(out).toContain("Queso");
  });

  it("cuts long text at the last end of sentence", () => {
    const text = "Una frase corta. ".repeat(200);
    const out = cleanTextForSpeech(text, 100);
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out.endsWith(".")).toBe(true);
  });

  it("returns an empty string when only symbols are left", () => {
    expect(cleanTextForSpeech("🍅🍅 **  **")).toBe("");
  });
});

describe("buildSpeechText", () => {
  it("adds the fixed confirmation phrase only when there are pending actions, even to trimmed text", () => {
    expect(buildSpeechText("Listo.", false)).toBe("Listo.");
    expect(buildSpeechText("Listo.", true)).toBe(`Listo. ${CONFIRM_ON_SCREEN_PHRASE}.`);
    const long = buildSpeechText("Frase larga aquí. ".repeat(300), true);
    expect(long.endsWith(`${CONFIRM_ON_SCREEN_PHRASE}.`)).toBe(true);
  });
});

describe("audio helpers", () => {
  it("normalizes the content type and rejects the ones not allowed", () => {
    expect(normalizeAudioType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(normalizeAudioType("AUDIO/MP4")).toBe("audio/mp4");
    expect(normalizeAudioType("audio/mpeg")).toBeNull();
    expect(normalizeAudioType("application/json")).toBeNull();
    expect(normalizeAudioType(undefined)).toBeNull();
  });

  it("reads the duration of a WAV from its header", () => {
    expect(wavDurationSeconds(wav(2))).toBeCloseTo(2, 1);
    expect(wavDurationSeconds(Buffer.from("not a wav at all"))).toBeNull();
  });
});

describe("OpenAI speech client", () => {
  const models = { stt: "stt-model", tts: "tts-model", voice: "coral" };

  it("transcribes in Spanish without retries and returns trimmed text", async () => {
    const create = vi.fn().mockResolvedValue({ text: "  hola mercadito  " });
    const sdk = { audio: { transcriptions: { create }, speech: { create: vi.fn() } } };
    const text = await createOpenAiSpeechClient(sdk, models, 1000).transcribe(Buffer.from("audio"), "audio/webm");
    expect(text).toBe("hola mercadito");
    expect(create.mock.calls[0][0]).toMatchObject({ model: "stt-model", language: "es" });
    expect(create.mock.calls[0][1]).toEqual({ timeout: 1000, maxRetries: 0 });
  });

  it("synthesizes MP3 with the configured model and voice", async () => {
    const create = vi.fn().mockResolvedValue({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
    const sdk = { audio: { transcriptions: { create: vi.fn() }, speech: { create } } };
    const audio = await createOpenAiSpeechClient(sdk, models, 1000).synthesize("hola");
    expect([...audio]).toEqual([1, 2, 3]);
    expect(create.mock.calls[0][0]).toMatchObject({ model: "tts-model", voice: "coral", input: "hola", response_format: "mp3" });
  });

  it("turns provider failures into a VoiceError (timeout or provider_error)", async () => {
    const boom = (name: string) => ({
      audio: {
        transcriptions: { create: vi.fn().mockRejectedValue(Object.assign(new Error("x"), { name })) },
        speech: { create: vi.fn().mockRejectedValue(new Error("down")) },
      },
    });
    await expect(createOpenAiSpeechClient(boom("APIConnectionTimeoutError"), models, 1).transcribe(Buffer.from("a"), "audio/webm")).rejects.toMatchObject({
      name: "VoiceError",
      code: "timeout",
    });
    await expect(createOpenAiSpeechClient(boom("Other"), models, 1).synthesize("hola")).rejects.toMatchObject({ code: "provider_error" });
  });
});

describe("fake speech client", () => {
  it("is deterministic: 'fake:' audio transcribes to its text, anything else to a fixed phrase, synthesis to silence", async () => {
    const fake = createFakeSpeechClient();
    expect(await fake.transcribe(Buffer.from("fake:sí, confirma"), "audio/webm")).toBe("sí, confirma");
    expect(await fake.transcribe(Buffer.from([1, 2, 3]), "audio/webm")).toBe("busca tomate");
    expect((await fake.synthesize("hola")).equals(SILENT_MP3)).toBe(true);
  });
});

describe("voice limits", () => {
  it("has a per-minute quota per kind, separate from the chat quota", async () => {
    const kv = createMemoryKv();
    for (let i = 0; i < 2; i++) expect((await checkVoiceRateLimit("u1", "stt", kv, 2)).allowed).toBe(true);
    const blocked = await checkVoiceRateLimit("u1", "stt", kv, 2);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfter).toBeGreaterThan(0);
    expect((await checkVoiceRateLimit("u1", "tts", kv, 2)).allowed).toBe(true);
    expect((await checkAssistantRateLimit("u1", kv, 2)).allowed).toBe(true);
  });

  it("caps the day per user and kind; a cap of 0 is off; the counter restarts the next UTC day", async () => {
    const kv = createMemoryKv();
    const now = new Date("2026-12-09T10:00:00Z");
    await recordVoiceUsage("u1", "stt", 590, kv, now);
    expect((await checkVoiceDaily("u1", "stt", kv, now, 600)).allowed).toBe(true);
    await recordVoiceUsage("u1", "stt", 10.2, kv, now);
    const blocked = await checkVoiceDaily("u1", "stt", kv, now, 600);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfter).toBe(secondsUntilTomorrow(now));
    expect((await checkVoiceDaily("u2", "stt", kv, now, 600)).allowed).toBe(true);
    expect((await checkVoiceDaily("u1", "tts", kv, now, 600)).allowed).toBe(true);
    expect((await checkVoiceDaily("u1", "stt", kv, now, 0)).allowed).toBe(true);
    expect((await checkVoiceDaily("u1", "stt", kv, new Date("2026-12-10T00:00:01Z"), 600)).allowed).toBe(true);
  });
});

describe("voice HTTP endpoints", () => {
  const app = express().use(express.json()).use("/assistant", assistantRouter);
  const token = (sub: string) => jwt.sign({ sub }, ENV.JWT_SECRET);
  const auth = (sub = "u1") => ({ Authorization: `Bearer ${token(sub)}` });
  const original = {
    key: ENV.OPENAI_API_KEY,
    provider: ENV.LLM_PROVIDER,
    voice: ENV.VOICE_ENABLED,
    rate: ENV.VOICE_RATE_LIMIT_PER_MIN,
    stt: ENV.VOICE_DAILY_STT_SECONDS,
    tts: ENV.VOICE_DAILY_TTS_CHARS,
    bytes: ENV.VOICE_MAX_AUDIO_BYTES,
  };
  let kv: ReturnType<typeof createMemoryKv>;
  let backend: ReturnType<typeof createMemoryBackend>["backend"];

  const transcribe = (body: Buffer | string, type = "audio/webm;codecs=opus", headers: Record<string, string> = {}, sub = "u1") =>
    request(app).post("/assistant/voice/transcribe").set(auth(sub)).set("Content-Type", type).set(headers).send(body as any);

  beforeEach(() => {
    kv = createMemoryKv();
    const mem = createMemoryBackend([]);
    backend = mem.backend;
    runtime.kv = kv;
    runtime.backend = backend;
    runtime.assistant = createAssistantService({ kv, backend, llm: () => ({ complete: async () => ({ type: "text", text: "hola" }) }) });
    (ENV as any).OPENAI_API_KEY = "";
    (ENV as any).LLM_PROVIDER = "fake";
    (ENV as any).VOICE_ENABLED = true;
  });
  afterEach(() => {
    (ENV as any).OPENAI_API_KEY = original.key;
    (ENV as any).LLM_PROVIDER = original.provider;
    (ENV as any).VOICE_ENABLED = original.voice;
    (ENV as any).VOICE_RATE_LIMIT_PER_MIN = original.rate;
    (ENV as any).VOICE_DAILY_STT_SECONDS = original.stt;
    (ENV as any).VOICE_DAILY_TTS_CHARS = original.tts;
    (ENV as any).VOICE_MAX_AUDIO_BYTES = original.bytes;
  });

  it("answers 401 to a visitor without a session on both routes", async () => {
    await request(app).post("/assistant/voice/transcribe").set("Content-Type", "audio/webm").send(Buffer.from("fake:hola")).expect(401);
    await request(app).post("/assistant/voice/speak").send({ text: "hola" }).expect(401);
  });

  it("status reports voice as true only when the assistant and the voice are on", async () => {
    expect((await request(app).get("/assistant/status").expect(200)).body.data.voice).toEqual({ stt: true, tts: true });
    (ENV as any).VOICE_ENABLED = false;
    expect((await request(app).get("/assistant/status").expect(200)).body.data.voice).toEqual({ stt: false, tts: false });
    (ENV as any).VOICE_ENABLED = true;
    (ENV as any).LLM_PROVIDER = "openai";
    expect((await request(app).get("/assistant/status").expect(200)).body.data).toMatchObject({ enabled: false, voice: { stt: false, tts: false } });
  });

  it("answers 503 on both routes with the voice off, or the assistant off (no key)", async () => {
    (ENV as any).VOICE_ENABLED = false;
    await transcribe("fake:hola").expect(503);
    await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "hola" }).expect(503);
    (ENV as any).VOICE_ENABLED = true;
    (ENV as any).LLM_PROVIDER = "openai";
    await transcribe("fake:hola").expect(503);
  });

  it("transcribes an audio and returns only the text", async () => {
    const res = await transcribe("fake:agrega 2 tomates", "audio/webm;codecs=opus", { "X-Audio-Duration": "3.2" }).expect(200);
    expect(res.body).toMatchObject({ ok: true, status: 200, data: { text: "agrega 2 tomates" } });
  });

  it("returns an empty text when the transcription has less than 2 characters", async () => {
    const res = await transcribe("fake:a", "audio/ogg").expect(200);
    expect(res.body.data.text).toBe("");
  });

  it("rejects an empty audio, a type not allowed and a missing type with 400", async () => {
    await transcribe(Buffer.alloc(0)).expect(400);
    await transcribe("fake:hola", "audio/mpeg").expect(400);
    await transcribe("fake:hola", "application/json").expect(400);
  });

  it("rejects an audio over the size limit with 413", async () => {
    (ENV as any).VOICE_MAX_AUDIO_BYTES = 100;
    await transcribe(Buffer.alloc(500, 1)).expect(413);
    await transcribe(Buffer.alloc(50, 1)).expect(200);
  });

  it("rejects an audio longer than the limit with 400, by the declared length or the WAV header", async () => {
    await transcribe("fake:hola", "audio/webm", { "X-Audio-Duration": "45" }).expect(400);
    await transcribe("fake:hola", "audio/webm", { "X-Audio-Duration": "30.4" }).expect(200);
    await transcribe(wav(40), "audio/wav").expect(400);
    await transcribe(wav(2), "audio/wav").expect(200);
  });

  it("answers 429 with Retry-After over the per-minute limit, and it does not spend the chat quota", async () => {
    (ENV as any).VOICE_RATE_LIMIT_PER_MIN = 2;
    await transcribe("fake:hola").expect(200);
    await transcribe("fake:hola").expect(200);
    const blocked = await transcribe("fake:hola").expect(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    // the chat still works
    await request(app).post("/assistant/messages").set(auth()).send({ message: "hola" }).expect(200);
    // and another user is not affected
    await transcribe("fake:hola", "audio/webm", {}, "u2").expect(200);
  });

  it("answers 429 with Retry-After once the daily cap of audio seconds is reached", async () => {
    (ENV as any).VOICE_DAILY_STT_SECONDS = 10;
    await transcribe("fake:hola", "audio/webm", { "X-Audio-Duration": "10" }).expect(200);
    const blocked = await transcribe("fake:hola", "audio/webm", { "X-Audio-Duration": "1" }).expect(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect(blocked.body.message).toMatch(/límite diario/);
  });

  it("an audio of unknown length is charged as the maximum duration", async () => {
    (ENV as any).VOICE_DAILY_STT_SECONDS = 40;
    await transcribe("fake:hola").expect(200);
    await transcribe("fake:hola").expect(200);
    await transcribe("fake:hola").expect(429);
  });

  it("speak answers MP3 audio and never caches it", async () => {
    const res = await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "Hola, **bienvenido**" }).expect(200);
    expect(res.headers["content-type"]).toMatch(/audio\/mpeg/);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(Buffer.from(res.body).equals(SILENT_MP3)).toBe(true);
  });

  it("speak validates the text: empty, only symbols and too long answer 400", async () => {
    await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "  " }).expect(400);
    await request(app).post("/assistant/voice/speak").set(auth()).send({}).expect(400);
    await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "🍅🍅" }).expect(400);
    await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "a".repeat(1501) }).expect(400);
  });

  it("speak has its own per-minute limit and daily cap of characters", async () => {
    (ENV as any).VOICE_RATE_LIMIT_PER_MIN = 2;
    await transcribe("fake:hola").expect(200);
    await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "uno" }).expect(200);
    await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "dos" }).expect(200);
    const blocked = await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "tres" }).expect(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);

    (ENV as any).VOICE_RATE_LIMIT_PER_MIN = 50;
    (ENV as any).VOICE_DAILY_TTS_CHARS = 5;
    await request(app).post("/assistant/voice/speak").set(auth("u3")).send({ text: "Hola, buenos días" }).expect(200);
    await request(app).post("/assistant/voice/speak").set(auth("u3")).send({ text: "otra" }).expect(429);
  });

  it("answers 503 without leaking details when the provider fails, and the chat keeps working", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.spyOn(getSpeechClient(), "transcribe").mockRejectedValue(new VoiceError("secret provider detail", "provider_error"));
    const res = await transcribe("fake:hola").expect(503);
    expect(JSON.stringify(res.body)).not.toContain("secret provider detail");
    expect(spy.mock.calls.flat().join(" ")).not.toContain("secret provider detail");
    await request(app).post("/assistant/messages").set(auth()).send({ message: "hola" }).expect(200);
    failing.mockRestore();
    spy.mockRestore();
  });

  it("a transcript that says 'sí, confirma' is only text: the voice routes never touch the pending actions", async () => {
    const confirmSpy = vi.spyOn(backend, "addToCart");
    const res = await transcribe("fake:sí, confirma y paga").expect(200);
    expect(res.body.data.text).toBe("sí, confirma y paga");
    await request(app).post("/assistant/voice/speak").set(auth()).send({ text: "Listo", pendingActions: true }).expect(200);
    expect(confirmSpy).not.toHaveBeenCalled();
    // there is no voice route that confirms: only POST /actions/:id/confirm does
    const voiceRoutes = (assistantRouter as any).stack.filter((l: any) => l.route?.path.startsWith("/voice")).map((l: any) => l.route.path);
    expect(voiceRoutes.sort()).toEqual(["/voice/speak", "/voice/transcribe"]);
  });
});
