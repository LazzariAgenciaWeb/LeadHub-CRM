import { NextRequest, NextResponse } from "next/server";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { getProactivePrefs, setProactivePrefs } from "@/lib/personal-assistant/suggestions";

/**
 * Preferências do proativo (Meu Perfil).
 * GET → { prefs }  ·  PUT { suggestions?, learn? }
 */
export async function GET() {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  return NextResponse.json({ prefs: await getProactivePrefs(auth.userId) });
}

export async function PUT(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  return NextResponse.json({ prefs: await setProactivePrefs(auth.userId, body) });
}
