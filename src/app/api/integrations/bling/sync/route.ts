import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runBlingSync } from "@/lib/bling-sync";
import { resolveBlingCompany } from "@/lib/bling-route";

// POST /api/integrations/bling/sync
//
// "Sincronizar agora": vincula cadastros por CNPJ e espelha o financeiro a
// partir da data de corte. Não depende do sync automático estar ligado.
export async function POST(req: NextRequest) {
  const who = await resolveBlingCompany(req);
  if (!who.ok) return NextResponse.json({ error: who.error }, { status: who.status });

  const integ = await prisma.blingIntegration.findUnique({ where: { companyId: who.companyId }, select: { id: true } });
  if (!integ) return NextResponse.json({ error: "Bling não conectado para esta empresa." }, { status: 400 });

  try {
    const report = await runBlingSync(who.companyId, "manual");
    return NextResponse.json({ ok: true, report });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message ?? "Falha no sync" }, { status: 500 });
  }
}
