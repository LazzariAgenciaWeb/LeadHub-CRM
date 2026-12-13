import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createSelected } from "@/lib/bling-sync";
import { resolveBlingCompany } from "@/lib/bling-route";

// POST /api/integrations/bling/clientes
// Body: { createHere?: string[] (ids de contato do Bling), createInBling?: string[] (ids de empresa do GoHub) }
//
// Cria SÓ os cadastros marcados na pré-visualização. O sync automático nunca cria.
export async function POST(req: NextRequest) {
  const who = await resolveBlingCompany(req);
  if (!who.ok) return NextResponse.json({ error: who.error }, { status: who.status });

  const integ = await prisma.blingIntegration.findUnique({ where: { companyId: who.companyId }, select: { id: true } });
  if (!integ) return NextResponse.json({ error: "Bling não conectado para esta empresa." }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const createHere = Array.isArray(body.createHere) ? body.createHere.map(String) : [];
  const createInBling = Array.isArray(body.createInBling) ? body.createInBling.map(String) : [];
  if (createHere.length + createInBling.length === 0) {
    return NextResponse.json({ error: "Nada marcado." }, { status: 400 });
  }
  try {
    const result = await createSelected(who.companyId, { createHere, createInBling });
    return NextResponse.json({ ok: true, ...result });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message ?? "Falha ao criar" }, { status: 500 });
  }
}
