import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveBlingCompany } from "@/lib/bling-route";

// PATCH /api/integrations/bling/settings
// Body: { autoSync?: boolean, financeCutoff?: "YYYY-MM-DD" | null }
//
// Liga/desliga o sync automático e define a data de corte do financeiro.
// O automático só liga com data de corte definida.
export async function PATCH(req: NextRequest) {
  const who = await resolveBlingCompany(req);
  if (!who.ok) return NextResponse.json({ error: who.error }, { status: who.status });

  const integ = await prisma.blingIntegration.findUnique({
    where: { companyId: who.companyId },
    select: { id: true, financeCutoff: true },
  });
  if (!integ) return NextResponse.json({ error: "Bling não conectado para esta empresa." }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const data: { autoSync?: boolean; financeCutoff?: Date | null } = {};

  if (body.financeCutoff !== undefined) {
    if (body.financeCutoff === null || body.financeCutoff === "") {
      data.financeCutoff = null;
    } else {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(body.financeCutoff));
      if (!m) return NextResponse.json({ error: "Data de corte inválida (use AAAA-MM-DD)." }, { status: 400 });
      data.financeCutoff = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0));
    }
  }
  if (body.autoSync !== undefined) data.autoSync = !!body.autoSync;

  const cutoffAfter = data.financeCutoff !== undefined ? data.financeCutoff : integ.financeCutoff;
  if (data.autoSync && !cutoffAfter) {
    return NextResponse.json({ error: "Defina a data de corte antes de ligar o sync automático." }, { status: 400 });
  }
  if (data.financeCutoff === null) data.autoSync = false; // sem corte, nada de automático

  const saved = await prisma.blingIntegration.update({
    where: { companyId: who.companyId },
    data,
    select: { autoSync: true, financeCutoff: true },
  });
  return NextResponse.json({ ok: true, ...saved });
}
