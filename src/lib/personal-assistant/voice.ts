import { prisma } from "@/lib/prisma";
import { getOpenAIConfig } from "@/lib/openai";

/**
 * Voz do assistente pessoal (texto → fala).
 *
 * Usa a mesma chave da OpenAI que já transcreve os áudios — não precisa de
 * conta nova. Três usos: botão "ouvir" no chat do app, resposta em áudio no
 * grupo do WhatsApp e o resumo da manhã falado.
 *
 * Preferências são por usuário e moram em Setting (`assistant_voice:<userId>`),
 * no mesmo padrão dos outros controles do assistente.
 */

/** Vozes da OpenAI, com rótulo em português pra tela. */
export const TTS_VOICES = [
  { id: "ash", label: "Ash — masculina, casual" },
  { id: "onyx", label: "Onyx — masculina, grave" },
  { id: "echo", label: "Echo — masculina, neutra" },
  { id: "sage", label: "Sage — feminina, calma" },
  { id: "coral", label: "Coral — feminina, animada" },
  { id: "nova", label: "Nova — feminina, clara" },
  { id: "shimmer", label: "Shimmer — feminina, suave" },
  { id: "alloy", label: "Alloy — neutra" },
] as const;
export type TtsVoice = (typeof TTS_VOICES)[number]["id"];
const DEFAULT_VOICE: TtsVoice = "ash";

/** Quando responder com áudio no grupo do WhatsApp. */
export const WHATSAPP_VOICE_MODES = ["audio", "always", "off"] as const;
export type WhatsappVoiceMode = (typeof WHATSAPP_VOICE_MODES)[number];

export interface VoicePrefs {
  voice: TtsVoice;
  /** audio = só quando eu mandar áudio · always = toda resposta · off = nunca */
  whatsapp: WhatsappVoiceMode;
  /** Resumo da manhã também em áudio. */
  daily: boolean;
}

export const DEFAULT_VOICE_PREFS: VoicePrefs = { voice: DEFAULT_VOICE, whatsapp: "audio", daily: false };

const prefsKey = (userId: string) => `assistant_voice:${userId}`;

export function cleanVoicePrefs(input: unknown, base: VoicePrefs = DEFAULT_VOICE_PREFS): VoicePrefs {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const voice = TTS_VOICES.some((v) => v.id === raw.voice) ? (raw.voice as TtsVoice) : base.voice;
  const whatsapp = (WHATSAPP_VOICE_MODES as readonly string[]).includes(raw.whatsapp as string) ? (raw.whatsapp as WhatsappVoiceMode) : base.whatsapp;
  const daily = typeof raw.daily === "boolean" ? raw.daily : base.daily;
  return { voice, whatsapp, daily };
}

export async function getVoicePrefs(userId: string): Promise<VoicePrefs> {
  const row = await prisma.setting.findUnique({ where: { key: prefsKey(userId) } });
  if (!row) return DEFAULT_VOICE_PREFS;
  try { return cleanVoicePrefs(JSON.parse(row.value)); } catch { return DEFAULT_VOICE_PREFS; }
}

export async function setVoicePrefs(userId: string, patch: unknown): Promise<VoicePrefs> {
  const next = cleanVoicePrefs(patch, await getVoicePrefs(userId));
  const value = JSON.stringify(next);
  await prisma.setting.upsert({ where: { key: prefsKey(userId) }, update: { value }, create: { key: prefsKey(userId), value } });
  return next;
}

/** Teto do que vira fala: resposta longa é pra ler, não pra ouvir. */
export const SPEECH_MAX_CHARS = 1400;

/**
 * Prepara um texto de chat pra ser FALADO: tira markdown, links, ids, emojis e
 * marcas do WhatsApp, e corta no teto fechando numa frase inteira.
 */
export function speechText(text: string, max = SPEECH_MAX_CHARS): string {
  let t = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]*\)/g, "$1") // [rótulo](link) → rótulo
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\(?\bid\s*=\s*[a-z0-9_-]+\)?/gi, " ")
    .replace(/^\s*Link:\s*$/gim, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/[*_~`>|]/g, "")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, ". ")
    .replace(/([.!?:;,])\s*\.(\s|$)/g, "$1$2")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  t = (end > max * 0.5 ? cut.slice(0, end + 1) : cut.slice(0, cut.lastIndexOf(" "))).trim();
  return `${t} O restante está no texto.`;
}

export type SpeechFormat = "mp3" | "opus";
export type SpeechResult =
  | { ok: true; audio: Buffer; mimeType: string; model: string }
  | { ok: false; error: string; status: number };

const TTS_MODEL = "gpt-4o-mini-tts";
const TTS_FALLBACK_MODEL = "tts-1";
const TTS_INSTRUCTIONS = "Fale em português do Brasil, com sotaque brasileiro, em tom natural e direto, como um assistente pessoal conversando. Ritmo um pouco acelerado, sem soar robótico.";

/**
 * Gera o áudio. `text` já deve vir limpo (speechText). Tenta o modelo novo
 * (aceita instrução de estilo); se a conta não tiver acesso, cai no tts-1.
 */
export async function synthesizeSpeech(args: { text: string; voice?: string; format?: SpeechFormat; companyId?: string | null; userId?: string | null }): Promise<SpeechResult> {
  const text = args.text.trim();
  if (!text) return { ok: false, error: "Nada pra falar.", status: 400 };
  const config = await getOpenAIConfig();
  if (!config) return { ok: false, error: "OpenAI não configurada (a voz usa a mesma chave da transcrição de áudio).", status: 503 };
  const voice = TTS_VOICES.some((v) => v.id === args.voice) ? args.voice! : DEFAULT_VOICE;
  const format: SpeechFormat = args.format ?? "mp3";

  const call = (model: string) => fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({ model, voice, input: text, response_format: format, ...(model === TTS_MODEL ? { instructions: TTS_INSTRUCTIONS } : {}) }),
  });

  try {
    let model = TTS_MODEL;
    let res = await call(model);
    if (!res.ok && [400, 403, 404].includes(res.status)) {
      console.warn("[assistente/voz]", model, "indisponível:", res.status, (await res.text()).slice(0, 200));
      model = TTS_FALLBACK_MODEL;
      res = await call(model);
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      console.error("[assistente/voz] erro:", res.status, body);
      return { ok: false, error: res.status === 401 ? "Chave da OpenAI inválida." : "Não consegui gerar o áudio.", status: 502 };
    }
    const audio = Buffer.from(await res.arrayBuffer());
    if (args.companyId) {
      // Só registro (não consome a cota de interações): 1 linha por áudio, com
      // o tamanho do texto no lugar dos tokens de entrada.
      await prisma.aiUsageLog.create({
        data: { companyId: args.companyId, endpoint: "assistente-voz", model, tokensPrompt: text.length, tokensCompletion: 0, tokensTotal: text.length, userId: args.userId ?? null },
      }).catch((e) => console.error("[assistente/voz] usage log:", e));
    }
    return { ok: true, audio, mimeType: format === "opus" ? "audio/ogg" : "audio/mpeg", model };
  } catch (e) {
    console.error("[assistente/voz] exceção:", e);
    return { ok: false, error: "Não consegui gerar o áudio.", status: 502 };
  }
}
