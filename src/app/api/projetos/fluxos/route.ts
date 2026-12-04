import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { flowAdmin } from "./auth";
import { readFlow, sanitizeFlowStatuses, flowProblem } from "@/lib/task-flow-shared";
import { FLOW_SELECT } from "@/lib/task-flow";

// GET  /api/projetos/fluxos → fluxos da empresa
// POST /api/projetos/fluxos { name, statuses, onSendId?, onApproveId?, onAdjustId? }

export async function GET() {
  const a = await flowAdmin();
  if ("error" in a) return a.error;
  const rows = await prisma.taskFlow.findMany({ where: { companyId: a.companyId }, orderBy: { createdAt: "asc" }, select: FLOW_SELECT });
  return NextResponse.json(rows.map(readFlow));
}

export async function POST(req: NextRequest) {
  const a = await flowAdmin();
  if ("error" in a) return a.error;
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim().slice(0, 60);
  if (!name) return NextResponse.json({ error: "Dê um nome pro fluxo." }, { status: 400 });
  const statuses = sanitizeFlowStatuses(body.statuses);
  const problem = flowProblem(statuses);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const pick = (v: unknown) => (typeof v === "string" && statuses.some((s) => s.id === v) ? v : null);
  const row = await prisma.taskFlow.create({
    data: {
      companyId: a.companyId, name, statuses,
      onSendId: pick(body.onSendId), onApproveId: pick(body.onApproveId), onAdjustId: pick(body.onAdjustId),
    },
    select: FLOW_SELECT,
  });
  return NextResponse.json(readFlow(row), { status: 201 });
}
