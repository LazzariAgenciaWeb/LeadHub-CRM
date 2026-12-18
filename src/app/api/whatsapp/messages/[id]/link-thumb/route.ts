import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/whatsapp/messages/[id]/link-thumb
 *
 * Serve a miniatura do preview de link (YouTube, Instagram, qualquer site) que
 * o WhatsApp de quem mandou já entregou junto com a mensagem. Fica numa coluna
 * própria (Message.linkThumb) justamente pra NÃO trafegar na listagem de
 * mensagens — mesmo motivo do /media (ver o aviso em ../../route.ts).
 *
 * Auth: logado + mesma empresa (SUPER_ADMIN passa) + visibilidade (instância
 * privada / conversa bloqueada) — igual ao /media.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getEffectiveSession();
  if (!session) return new NextResponse("Não autorizado", { status: 401 });

  const userRole = (session.user as any).role;
  const userCompanyId = (session.user as any).companyId;

  const { id } = await params;

  const msg = await prisma.message.findUnique({
    where: { id },
    select: {
      linkThumb: true,
      companyId: true,
      conversation: { select: { instanceId: true, syncBlocked: true } },
    },
  });

  if (!msg) return new NextResponse("Não encontrado", { status: 404 });

  if (userRole !== "SUPER_ADMIN" && msg.companyId !== userCompanyId) {
    return new NextResponse("Não autorizado", { status: 403 });
  }

  if (msg.conversation) {
    const { canUserSeeConversation } = await import("@/lib/whatsapp-visibility");
    if (!(await canUserSeeConversation(session, msg.conversation))) {
      return new NextResponse("Não autorizado", { status: 403 });
    }
  }

  if (!msg.linkThumb) return new NextResponse("Sem miniatura", { status: 404 });

  const buf = Buffer.from(msg.linkThumb, "base64");
  return new NextResponse(buf, {
    status: 200,
    headers: {
      // O WhatsApp só manda jpeg nesse campo.
      "Content-Type": "image/jpeg",
      "Content-Length": String(buf.byteLength),
      // A miniatura nunca muda depois de gravada.
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Disposition": "inline",
    },
  });
}
