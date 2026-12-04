import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { flowAdmin } from "../auth";

// PUT /api/projetos/fluxos/servico { serviceId, flowId?: string | null, adjustDays?: number | null }
// Fluxo padrão das etapas deste serviço (a etapa pode trocar no projeto).
export async function PUT(req: NextRequest) {
  const a = await flowAdmin();
  if ("error" in a) return a.error;
  const body = await req.json().catch(() => ({}));
  const svc = await prisma.service.findFirst({ where: { id: String(body.serviceId ?? ""), companyId: a.companyId }, select: { id: true } });
  if (!svc) return NextResponse.json({ error: "Serviço não encontrado" }, { status: 404 });
  // Dias úteis somados ao prazo por peça alterada pelo cliente (null = padrão 2).
  if ("adjustDays" in body) {
    const v = body.adjustDays === null || body.adjustDays === "" ? null : Math.round(Number(body.adjustDays));
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 30)) {
      return NextResponse.json({ error: "Use de 0 a 30 dias úteis." }, { status: 400 });
    }
    await prisma.service.update({ where: { id: svc.id }, data: { adjustDaysPerPiece: v } });
    if (!("flowId" in body)) return NextResponse.json({ ok: true, adjustDays: v });
  }
  let flowId: string | null = null;
  if (body.flowId) {
    const f = await prisma.taskFlow.findFirst({ where: { id: String(body.flowId), companyId: a.companyId }, select: { id: true } });
    if (!f) return NextResponse.json({ error: "Fluxo não encontrado" }, { status: 404 });
    flowId = f.id;
  }
  await prisma.service.update({ where: { id: svc.id }, data: { taskFlowId: flowId } });
  return NextResponse.json({ ok: true, flowId });
}
