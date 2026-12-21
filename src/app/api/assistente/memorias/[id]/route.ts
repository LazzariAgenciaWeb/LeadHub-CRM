import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { cleanCategory, cleanMemoryContent, looksLikeSecret } from "@/lib/personal-assistant/memory";

/** PATCH { content?, category? } · DELETE — um fato da memória do assistente. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const existing = await prisma.assistantMemory.findFirst({ where: { id, userId: auth.userId }, select: { id: true } });
  if (!existing) return NextResponse.json({ error: "Não encontrado" }, { status: 404 });
  let body: { content?: unknown; category?: unknown } | null;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  const data: { content?: string; category?: string; source?: string } = {};
  if (typeof body?.content === "string") {
    const content = cleanMemoryContent(body.content);
    if (content.length < 5) return NextResponse.json({ error: "Fato muito curto." }, { status: 400 });
    if (looksLikeSecret(content)) return NextResponse.json({ error: "Isso parece senha, chave ou dado de cartão — não guardo na memória." }, { status: 400 });
    data.content = content;
    data.source = "MANUAL";
  }
  if (typeof body?.category === "string") data.category = cleanCategory(body.category);
  if (!Object.keys(data).length) return NextResponse.json({ error: "Nada pra alterar" }, { status: 400 });
  const row = await prisma.assistantMemory.update({
    where: { id },
    data,
    select: { id: true, content: true, category: true, source: true, createdAt: true, updatedAt: true },
  });
  return NextResponse.json(row);
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const n = await prisma.assistantMemory.deleteMany({ where: { id, userId: auth.userId } });
  if (!n.count) return NextResponse.json({ error: "Não encontrado" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
