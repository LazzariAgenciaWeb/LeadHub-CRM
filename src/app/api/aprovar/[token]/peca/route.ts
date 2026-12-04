import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readPicks, type ApprovalPick } from "@/lib/approval";
import { pieceOrder, fileLabelOf } from "@/lib/approval-adjustments";

// POST /api/aprovar/[token]/peca
// Body: { itemId, name, undo? }
//
// Cliente aprova UM item da peça (arte, vídeo ou texto 📌) sem aprovar o
// resto — ou desfaz. Vale só enquanto a peça espera o cliente. Quando todos
// os itens estão aprovados, a resposta diz `all: true` e a página fecha a
// aprovação da peça (mesmo POST /api/aprovar/[token] de sempre).
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const body = await req.json().catch(() => ({}));
  const name = String(body?.name ?? "").trim().slice(0, 80);
  const itemId = typeof body?.itemId === "string" ? body.itemId : "";
  const undo = body?.undo === true;
  if (name.length < 2) return NextResponse.json({ error: "Escreva seu nome pra registrar quem aprovou." }, { status: 400 });

  const task = await prisma.projectTask.findUnique({
    where: { approvalToken: token },
    select: {
      id: true, projectId: true, status: true, comments: true,
      approvalRound: true, approvalFileIds: true, approvalLinks: true, approvalSentAt: true, approvalPicks: true,
    },
  });
  if (!task) return NextResponse.json({ error: "Link inválido" }, { status: 404 });
  if (task.status !== "AGUARDANDO_CLIENTE") return NextResponse.json({ error: "Esta peça não está esperando aprovação." }, { status: 409 });

  const order = await pieceOrder(task);
  if (!order.includes(itemId)) return NextResponse.json({ error: "Item não encontrado nesta versão." }, { status: 404 });

  if (!undo) {
    const anotado = await prisma.projectTaskAdjustment.count({
      where: { taskId: task.id, round: task.approvalRound, sentAt: null, fileId: itemId },
    });
    if (anotado) {
      return NextResponse.json({ error: "Tem ajuste anotado neste item. Tire o ajuste da lista antes de aprovar." }, { status: 409 });
    }
  }

  const atual = readPicks(task.approvalPicks).filter((p) => order.includes(p.id) && p.id !== itemId);
  const picks: ApprovalPick[] = undo ? atual : [...atual, { id: itemId, by: name, at: new Date().toISOString() }];
  await prisma.projectTask.update({ where: { id: task.id }, data: { approvalPicks: picks } });

  const label = fileLabelOf(order, itemId) ?? "item";
  await prisma.projectTaskEvent.create({
    data: {
      taskId: task.id, projectId: task.projectId, type: undo ? "ITEM_UNAPPROVED" : "ITEM_APPROVED",
      fromText: itemId, toText: `${label}|${name}`, authorName: name, byClient: true,
    },
  }).catch(() => {});

  const ok = new Set(picks.map((p) => p.id));
  return NextResponse.json({ ok: true, picks, all: order.every((id) => ok.has(id)) });
}
