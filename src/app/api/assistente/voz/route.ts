import { NextRequest, NextResponse } from "next/server";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { getOpenAIConfig } from "@/lib/openai";
import { getVoicePrefs, setVoicePrefs, TTS_VOICES } from "@/lib/personal-assistant/voice";

/**
 * Preferências de voz do assistente pessoal (Meu Perfil).
 * GET → { prefs, voices, configured }  ·  PUT { voice?, whatsapp?, daily? }
 */
export async function GET() {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const [prefs, openai] = await Promise.all([getVoicePrefs(auth.userId), getOpenAIConfig()]);
  return NextResponse.json({ prefs, voices: TTS_VOICES, configured: !!openai });
}

export async function PUT(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  return NextResponse.json({ prefs: await setVoicePrefs(auth.userId, body) });
}
