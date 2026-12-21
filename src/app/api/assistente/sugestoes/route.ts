import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { ensureDailySuggestions, listPendingSuggestions } from "@/lib/personal-assistant/suggestions";

/**
 * GET /api/assistente/sugestoes → { items }
 * Sugestões do assistente esperando aprovação. Abrir a tela também dispara a
 * geração do dia (1x por dia por usuário), pra quem não usa o grupo do WhatsApp.
 */
export async function GET() {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const user = await prisma.user.findUnique({ where: { id: auth.userId }, select: { companyId: true, role: true } });
  if (user?.companyId) {
    await ensureDailySuggestions({ userId: auth.userId, companyId: user.companyId, isManager: user.role !== "CLIENT" })
      .catch((e) => console.error("[assistente/sugestoes] gerar:", e));
  }
  return NextResponse.json({ items: await listPendingSuggestions(auth.userId) });
}
