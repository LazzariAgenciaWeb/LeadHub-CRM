import { NextRequest, NextResponse } from "next/server";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { answerResolution } from "@/lib/personal-assistant/context";

/**
 * POST /api/assistente/notas/:id/resolucao { action: "confirm" | "reject" }
 * Resposta de 1 toque ao selo "parece resolvido": confirmar conclui o item com
 * a prova como resultado; recusar mantém aberto e não marca de novo pela mesma prova.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  let body: { action?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  if (body.action !== "confirm" && body.action !== "reject") return NextResponse.json({ error: "Ação inválida" }, { status: 400 });
  const r = await answerResolution(auth.userId, id, body.action);
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: 409 });
}
