import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveBlingCompany } from "@/lib/bling-route";
import { syncBlingPanel } from "@/lib/bling-painel";

// POST /api/financeiro/painel
//
// "Atualizar" do Painel financeiro: relê do Bling as contas em aberto. Só
// administrador (a leitura inclui contas a pagar). Não mexe em cobrança.
export async function POST(req: NextRequest) {
  const who = await resolveBlingCompany(req);
  if (!who.ok) return NextResponse.json({ error: who.error }, { status: who.status });

  const integ = await prisma.blingIntegration.findUnique({ where: { companyId: who.companyId }, select: { id: true } });
  if (!integ) return NextResponse.json({ error: "Bling não conectado para esta empresa." }, { status: 400 });

  try {
    return NextResponse.json({ ok: true, status: await syncBlingPanel(who.companyId) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Falha ao atualizar" }, { status: 500 });
  }
}
