import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { delegateNote } from "@/lib/personal-assistant/intake";
import { runToolDirect } from "@/lib/personal-assistant/engine";
import { logNoteEvent } from "@/lib/personal-assistant/note-events";

/** POST { assigneeId, instrucoes? } → chamado interno pro responsável; item fica em Delegar até o chamado fechar. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  const me = await prisma.user.findUnique({ where: { id: auth.userId }, select: { companyId: true, name: true, role: true } });
  if (!me?.companyId) return NextResponse.json({ error: "Usuário sem empresa" }, { status: 400 });
  const note = await prisma.assistantNote.findFirst({ where: { id, userId: auth.userId }, select: { id: true, title: true, body: true, dueAt: true, projectTaskIds: true } });
  if (!note) return NextResponse.json({ error: "Não encontrado" }, { status: 404 });
  const assignee = await prisma.user.findFirst({ where: { id: String(body?.assigneeId ?? ""), companyId: me.companyId }, select: { id: true, name: true } });
  if (!assignee) return NextResponse.json({ error: "Responsável inválido" }, { status: 400 });

  // Item que acompanha UMA tarefa de projeto: delegar = passar a tarefa pra
  // pessoa (mesma regra do atualizar_tarefa_projeto), não abrir chamado sobre ela.
  if (note.projectTaskIds.length === 1) {
    const r = await runToolDirect(auth.userId, "APP", "atualizar_tarefa_projeto", { id: note.projectTaskIds[0], assigneeId: assignee.id });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
    // Fica aberto no quadrante Delegar pra acompanhar (fora da fila e dos
    // alarmes) e conclui sozinho quando a tarefa for concluída (task-links).
    await prisma.assistantNote.update({ where: { id: note.id }, data: { important: false, urgent: true, inMatrix: true, delegatedToName: assignee.name, delegatedAt: new Date() } });
    await logNoteEvent(note.id, "EDITED", "APP", `Delegado para ${assignee.name} — a tarefa do projeto passou pra ele(a).`);
    return NextResponse.json({ ok: true, assignee: assignee.name, reassigned: true });
  }

  const { ticketId, url } = await delegateNote(
    { companyId: me.companyId, userId: auth.userId, userName: me.name, role: me.role }, note, assignee,
    { instructions: typeof body?.instrucoes === "string" ? body.instrucoes : null, source: "APP" },
  );
  return NextResponse.json({ ok: true, ticketId, assignee: assignee.name, url });
}
