import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { flowAdmin } from "../auth";
import { readFlow, sanitizeFlowStatuses, flowProblem } from "@/lib/task-flow-shared";
import { FLOW_SELECT } from "@/lib/task-flow";

// PATCH  /api/projetos/fluxos/[flowId] { name?, statuses?, onSendId?, onApproveId?, onAdjustId? }
// DELETE /api/projetos/fluxos/[flowId] — serviços/etapas que usavam voltam pros 4 status padrão.

async function load(flowId: string, companyId: string) {
  return prisma.taskFlow.findFirst({ where: { id: flowId, companyId }, select: FLOW_SELECT });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ flowId: string }> }) {
  const a = await flowAdmin();
  if ("error" in a) return a.error;
  const { flowId } = await params;
  const cur = await load(flowId, a.companyId);
  if (!cur) return NextResponse.json({ error: "Fluxo não encontrado" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const data: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = String(body.name ?? "").trim().slice(0, 60);
    if (!name) return NextResponse.json({ error: "Dê um nome pro fluxo." }, { status: 400 });
    data.name = name;
  }
  let statuses = readFlow(cur).statuses;
  if (body.statuses !== undefined) {
    statuses = sanitizeFlowStatuses(body.statuses);
    const problem = flowProblem(statuses);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    data.statuses = statuses;
  }
  const pick = (v: unknown) => (typeof v === "string" && statuses.some((s) => s.id === v) ? v : null);
  for (const k of ["onSendId", "onApproveId", "onAdjustId"] as const) {
    if (body[k] !== undefined) data[k] = pick(body[k]);
    else if (body.statuses !== undefined) data[k] = pick(cur[k]); // status apagado sai do automático
  }
  const row = await prisma.taskFlow.update({ where: { id: flowId }, data, select: FLOW_SELECT });
  return NextResponse.json(readFlow(row));
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ flowId: string }> }) {
  const a = await flowAdmin();
  if ("error" in a) return a.error;
  const { flowId } = await params;
  const cur = await load(flowId, a.companyId);
  if (!cur) return NextResponse.json({ error: "Fluxo não encontrado" }, { status: 404 });
  await prisma.taskFlow.delete({ where: { id: flowId } });
  return NextResponse.json({ ok: true });
}
