import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { normalizarMes } from "@/lib/client-report";
import { enviarRelatorioNoGrupo, MOTIVO_TXT } from "@/lib/client-report-send";

// POST { mes: "YYYY-MM" } — manda agora o relatório desse mês no grupo do cliente.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getEffectiveSession();
  const user = session?.user as { role?: string; companyId?: string } | undefined;
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { id } = await params;
  const company = await prisma.company.findUnique({ where: { id }, select: { parentCompanyId: true } });
  if (!company?.parentCompanyId) return NextResponse.json({ error: "Cliente não encontrado" }, { status: 404 });
  if (user.role !== "SUPER_ADMIN" && !(company.parentCompanyId === user.companyId && user.role !== "CLIENT")) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }
  const body = await req.json().catch(() => ({}));
  const r = await enviarRelatorioNoGrupo(id, normalizarMes(body.mes));
  if (!r.ok) return NextResponse.json({ error: MOTIVO_TXT[r.motivo] }, { status: 400 });
  return NextResponse.json({ ok: true, grupos: r.grupos });
}
