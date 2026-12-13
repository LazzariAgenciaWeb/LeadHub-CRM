import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { previewBling } from "@/lib/bling-sync";
import { resolveBlingCompany } from "@/lib/bling-route";

// POST /api/integrations/bling/preview
//
// Dry-run: calcula o que o sync faria (cadastro + financeiro) SEM gravar nada.
// Devolve também uma amostra crua da API do Bling pra conferir os campos.
export async function POST(req: NextRequest) {
  const who = await resolveBlingCompany(req);
  if (!who.ok) return NextResponse.json({ error: who.error }, { status: who.status });

  const integ = await prisma.blingIntegration.findUnique({ where: { companyId: who.companyId }, select: { id: true } });
  if (!integ) return NextResponse.json({ error: "Bling não conectado para esta empresa." }, { status: 400 });

  try {
    const preview = await previewBling(who.companyId);
    return NextResponse.json({ ok: true, preview });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message ?? "Falha ao pré-visualizar" }, { status: 500 });
  }
}
