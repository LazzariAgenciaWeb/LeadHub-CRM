import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { can } from "@/lib/permissions";
import { presignDownload, storageEnabled } from "@/lib/storage/s3";

// GET /api/empresas/[id]/financeiro/[invId]/nota
//
// Abre o PDF da nota fiscal guardado no storage. Quem pode: o próprio cliente
// (mesma regra da página /meu-espaco/financeiro) e a agência dele com o
// Financeiro liberado. O link assinado vale poucos minutos.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string; invId: string }> }) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { id, invId } = await params;
  const role = (session.user as any)?.role as string;
  const userCompanyId = (session.user as any)?.companyId as string | undefined;

  const inv = await prisma.clientInvoice.findUnique({
    where: { id: invId },
    select: { clientCompanyId: true, status: true, invoiceUrl: true, nfseNumber: true, nfseFileKey: true, clientCompany: { select: { parentCompanyId: true } } },
  });
  if (!inv || inv.clientCompanyId !== id) return NextResponse.json({ error: "Não encontrado" }, { status: 404 });

  const cliente = !!userCompanyId && inv.clientCompanyId === userCompanyId && inv.status !== "CANCELADO";
  const agencia = can(session, "canViewFinanceiro") && (role === "SUPER_ADMIN" || (!!userCompanyId && inv.clientCompany.parentCompanyId === userCompanyId));
  if (!cliente && !agencia) return NextResponse.json({ error: "Não encontrado" }, { status: 404 });

  if (inv.nfseFileKey && storageEnabled()) {
    return NextResponse.redirect(await presignDownload(inv.nfseFileKey, `Nota fiscal ${inv.nfseNumber ?? ""}`.trim() + ".pdf"));
  }
  if (inv.invoiceUrl && /^https?:\/\//i.test(inv.invoiceUrl)) return NextResponse.redirect(inv.invoiceUrl);
  return NextResponse.json({ error: "Nota não disponível" }, { status: 404 });
}
