import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { logNoteEvent } from "@/lib/personal-assistant/note-events";

/**
 * POST { projectTaskId, quadrant } — tarefa de projeto arrastada da Fila do dia
 * pra um quadrante da matriz. Vira (ou reaproveita) um item do bloquinho que
 * ACOMPANHA a tarefa (projectTaskIds): some sozinho quando ela for concluída,
 * e a tarefa sai da fila pra não aparecer duas vezes. Delegar a partir daqui
 * reatribui a própria tarefa (ver notas/[id]/delegar).
 */
const FLAGS: Record<string, { important: boolean; urgent: boolean }> = {
  fazer: { important: true, urgent: true }, agendar: { important: true, urgent: false },
  delegar: { important: false, urgent: true }, eliminar: { important: false, urgent: false },
};

export async function POST(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  const flags = FLAGS[String(body?.quadrant)];
  const taskId = String(body?.projectTaskId ?? "");
  if (!flags || !taskId) return NextResponse.json({ error: "projectTaskId e quadrant obrigatórios" }, { status: 400 });
  const me = await prisma.user.findUnique({ where: { id: auth.userId }, select: { companyId: true } });
  if (!me?.companyId) return NextResponse.json({ error: "Usuário sem empresa" }, { status: 400 });
  const task = await prisma.projectTask.findFirst({
    where: { id: taskId, project: { setor: { companyId: me.companyId } } },
    select: { id: true, title: true, dueDate: true, done: true, project: { select: { id: true, name: true } } },
  });
  if (!task) return NextResponse.json({ error: "Tarefa de projeto não encontrada" }, { status: 404 });

  const existing = await prisma.assistantNote.findFirst({
    where: { userId: auth.userId, done: false, archivedAt: null, projectTaskIds: { has: task.id } },
    select: { id: true },
  });
  if (existing) {
    const n = await prisma.assistantNote.update({ where: { id: existing.id }, data: { ...flags, inMatrix: true } });
    return NextResponse.json(n);
  }
  const n = await prisma.assistantNote.create({
    data: {
      userId: auth.userId, companyId: me.companyId, kind: "TASK", title: task.title,
      body: `Projeto ${task.project.name}`, dueAt: task.dueDate, source: "APP",
      projectTaskIds: [task.id], ...flags, inMatrix: true,
    },
  });
  await logNoteEvent(n.id, "CREATED", "APP", `da fila: tarefa do projeto ${task.project.name}`);
  return NextResponse.json(n, { status: 201 });
}
