import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { getVoicePrefs, speechText, synthesizeSpeech } from "@/lib/personal-assistant/voice";

/**
 * POST /api/assistente/falar  { text, voice? }  → audio/mpeg
 * Botão "ouvir" do chat do app: transforma uma resposta do assistente em fala.
 * `voice` só é usado pra testar uma voz na tela de preferências.
 */
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  let body: { text?: unknown; voice?: unknown } | null;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  const raw = typeof body?.text === "string" ? body.text : "";
  if (!raw.trim()) return NextResponse.json({ error: "Texto vazio" }, { status: 400 });
  if (raw.length > 20000) return NextResponse.json({ error: "Texto muito longo" }, { status: 400 });

  const text = speechText(raw);
  if (!text) return NextResponse.json({ error: "Nada pra falar nesse texto." }, { status: 400 });
  const [prefs, user] = await Promise.all([
    getVoicePrefs(auth.userId),
    prisma.user.findUnique({ where: { id: auth.userId }, select: { companyId: true } }),
  ]);
  const r = await synthesizeSpeech({ text, voice: typeof body?.voice === "string" ? body.voice : prefs.voice, format: "mp3", companyId: user?.companyId, userId: auth.userId });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return new NextResponse(new Uint8Array(r.audio), {
    headers: { "Content-Type": r.mimeType, "Content-Length": String(r.audio.length), "Cache-Control": "no-store" },
  });
}
