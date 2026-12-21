import { NextRequest, NextResponse } from "next/server";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { listMemories, saveMemory, MEMORY_MAX_ITEMS } from "@/lib/personal-assistant/memory";

/**
 * Memória de longo prazo do assistente pessoal (Meu Perfil).
 * GET  → { items, max }
 * POST { content, category? } → grava um fato digitado à mão.
 */
export async function GET() {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  return NextResponse.json({ items: await listMemories(auth.userId), max: MEMORY_MAX_ITEMS });
}

export async function POST(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  let body: { content?: unknown; category?: unknown } | null;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  const r = await saveMemory({ userId: auth.userId, content: body?.content, category: body?.category, source: "MANUAL" });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json(r);
}
