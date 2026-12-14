import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { can } from "@/lib/permissions";
import { InvoiceOpError, registerInvoiceSend } from "@/lib/invoice-ops";

// POST /api/empresas/[id]/financeiro/[invId]/envio
// Body: { canal: "EMAIL"|"WHATSAPP", para, conteudo?, em? }
//
// Anota no histórico da fatura que o boleto/nota foi enviado. Só a AGÊNCIA
// dona do cliente registra (o cliente vê o resultado no portal, não escreve).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; invId: string }> }) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { id, invId } = await params;
  const role = (session.user as any)?.role as string;
  const userCompanyId = (session.user as any)?.companyId as string | undefined;

  const inv = await prisma.clientInvoice.findUnique({
    where: { id: invId },
    select: { clientCompanyId: true, clientCompany: { select: { parentCompanyId: true } } },
  });
  const agencyId = inv?.clientCompany.parentCompanyId;
  if (!inv || inv.clientCompanyId !== id || !agencyId) return NextResponse.json({ error: "Não encontrado" }, { status: 404 });
  if (!can(session, "canViewFinanceiro") || (role !== "SUPER_ADMIN" && agencyId !== userCompanyId)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  try {
    const r = await registerInvoiceSend({
      agencyId, invoiceId: invId,
      channel: body?.canal, to: body?.para, content: body?.conteudo,
      at: body?.em ? new Date(body.em) : null,
      actor: { name: session.user?.name ?? session.user?.email ?? null },
      source: "tela",
    });
    return NextResponse.json({
      log: { action: "ENVIADO", createdAt: r.em, meta: { canal: r.canal, conteudo: r.conteudo, para: r.para, em: r.em } },
    });
  } catch (e) {
    if (e instanceof InvoiceOpError) return NextResponse.json({ error: e.message }, { status: e.code === "NAO_ENCONTRADA" ? 404 : 400 });
    throw e;
  }
}
