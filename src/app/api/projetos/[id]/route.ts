import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { ProjectStatus } from "@/generated/prisma";
import { awardProjectDelivery, syncProjectStatus } from "@/lib/project-vigencia";
import { assertModule } from "@/lib/billing";
import { getViewer, canSeeProject } from "@/lib/visibility";
import { normalizeSegment } from "@/lib/project-segments";
import { isValidLead } from "@/lib/project-lead";

// GET /api/projetos/[id]
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return gate.response;

  const { id } = await params;
  const role          = (session.user as any).role as string;
  const userCompanyId = (session.user as any).companyId as string | undefined;

  const project = await prisma.setorClickupList.findUnique({
    where: { id },
    include: {
      setor:         { select: { id: true, name: true, companyId: true } },
      clientCompany: { select: { id: true, name: true } },
      members:       { include: { user: { select: { id: true, name: true, email: true } } } },
      accessUsers:   { select: { userId: true } },
    },
  });
  if (!project) return NextResponse.json({ error: "Projeto não encontrado" }, { status: 404 });

  if (role !== "SUPER_ADMIN" && project.setor.companyId !== userCompanyId) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  const viewer = await getViewer(session);
  if (!canSeeProject(viewer, {
    visibility: project.visibility,
    setorId: project.setorId,
    memberIds: project.members.map((m) => m.userId),
    accessUserIds: project.accessUsers.map((a) => a.userId),
  })) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  return NextResponse.json(project);
}

// PATCH /api/projetos/[id]
// Body: { name?, description?, type?, status?, startDate?, dueDate?, clientCompanyId?, memberIds?, leadUserId? }
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return gate.response;

  const { id } = await params;
  const role          = (session.user as any).role as string;
  const userCompanyId = (session.user as any).companyId as string | undefined;
  const userId        = (session.user as any).id as string | undefined;

  const existing = await prisma.setorClickupList.findUnique({
    where: { id },
    include: {
      setor:       { select: { companyId: true } },
      members:     { select: { userId: true } },
      accessUsers: { select: { userId: true } },
    },
  });
  if (!existing) return NextResponse.json({ error: "Projeto não encontrado" }, { status: 404 });
  if (role !== "SUPER_ADMIN" && existing.setor.companyId !== userCompanyId) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }
  const viewer = await getViewer(session);
  if (!canSeeProject(viewer, {
    visibility: existing.visibility,
    setorId: existing.setorId,
    memberIds: existing.members.map((m) => m.userId),
    accessUserIds: existing.accessUsers.map((a) => a.userId),
  })) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  const body = await req.json();
  const { name, description, type, status, startDate, dueDate, clientCompanyId, serviceId, memberIds, leadUserId, clickupListId, visibility, accessUserIds, setorId, approvalGroupJid, approvalGroupName, approvalReminderDays, approvalMaxReminders } = body;

  // Detecta transição pra ENTREGUE — gera pontos pros membros
  const movingToDelivered = status === "ProjectStatus" || status === "ENTREGUE";
  const wasNotDelivered   = existing.status !== "ENTREGUE";
  const becameDelivered   = movingToDelivered && wasNotDelivered;

  const data: any = {};
  if (name        !== undefined) data.name = name;
  if (description !== undefined) data.description = description ?? null;
  if (type        !== undefined) data.type = normalizeSegment(type);
  if (status      !== undefined) data.status = status as ProjectStatus;
  if (startDate   !== undefined) data.startDate = startDate ? new Date(startDate) : null;
  if (dueDate     !== undefined) data.dueDate = dueDate ? new Date(dueDate) : null;
  if (leadUserId !== undefined) {
    if (leadUserId && !(await isValidLead(String(leadUserId), existing.setor.companyId))) {
      return NextResponse.json({ error: "Responsável inválido" }, { status: 400 });
    }
    data.leadUserId = leadUserId ? String(leadUserId) : null;
  }
  if (clientCompanyId !== undefined) data.clientCompanyId = clientCompanyId ?? null;
  if (serviceId !== undefined) data.serviceId = serviceId || null;
  if (visibility !== undefined) data.visibility = visibility === "RESTRICTED" ? "RESTRICTED" : "OPEN";
  // Aprovação pelo WhatsApp: grupo do cliente + regra de lembrete.
  if (approvalGroupJid !== undefined) {
    const jid = typeof approvalGroupJid === "string" ? approvalGroupJid.trim() : "";
    if (jid && !jid.endsWith("@g.us")) return NextResponse.json({ error: "Grupo inválido" }, { status: 400 });
    data.approvalGroupJid  = jid || null;
    data.approvalGroupName = jid ? (String(approvalGroupName ?? "").trim().slice(0, 120) || null) : null;
  }
  if (approvalReminderDays !== undefined) data.approvalReminderDays = Math.min(30, Math.max(1, Math.round(Number(approvalReminderDays) || 2)));
  if (approvalMaxReminders !== undefined) data.approvalMaxReminders = Math.min(10, Math.max(0, Math.round(Number(approvalMaxReminders) || 0)));
  if (clickupListId !== undefined && typeof clickupListId === "string") {
    // String vazia = remover vínculo (projeto vira só interno). Não-vazia = trocar.
    const trimmed = clickupListId.trim();
    data.clickupListId = trimmed || null;
    // Ao trocar/remover a lista, descarta snapshot antigo (tasks eram de outra lista)
    await prisma.projectTaskState.deleteMany({ where: { projectId: id } }).catch(() => {});
  }

  // ── Troca do setor principal ────────────────────────────────────────────
  // O setor define a casa do projeto: quem o vê quando é Restrito e de onde
  // sai a lista de pessoas que podem ser membros. Só aceita setor da MESMA
  // empresa — mover projeto entre empresas trocaria o dono dos dados.
  let setorTrocado = false;
  if (setorId !== undefined && String(setorId) && String(setorId) !== existing.setorId) {
    const destino = await prisma.setor.findUnique({
      where:  { id: String(setorId) },
      select: { id: true, companyId: true },
    });
    if (!destino) return NextResponse.json({ error: "Setor não encontrado" }, { status: 400 });
    if (destino.companyId !== existing.setor.companyId) {
      return NextResponse.json({ error: "O setor precisa ser da mesma empresa" }, { status: 400 });
    }
    if (role !== "SUPER_ADMIN" && destino.companyId !== userCompanyId) {
      return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
    }
    data.setorId = destino.id;
    setorTrocado = true;
  }

  if (becameDelivered) data.deliveredAt = new Date();

  let project;
  try {
    project = await prisma.setorClickupList.update({
      where: { id },
      data,
      include: {
        members: { include: { user: { select: { id: true, name: true } } } },
      },
    });
  } catch (e: any) {
    // @@unique([setorId, clickupListId]): o setor de destino já tem um projeto
    // apontando pra essa mesma lista do ClickUp.
    if (e?.code === "P2002" && setorTrocado) {
      return NextResponse.json(
        { error: "O setor de destino já tem um projeto ligado a essa lista do ClickUp. Remova o vínculo antes de mover." },
        { status: 409 },
      );
    }
    throw e;
  }

  // Ao trocar de setor, os membros herdados do setor antigo ficariam órfãos —
  // aparecem como responsáveis mas não têm mais nada a ver com o projeto.
  // Mantém só quem também pertence ao setor novo.
  if (setorTrocado) {
    const doNovoSetor = await prisma.setorUser.findMany({
      where:  { setorId: data.setorId as string },
      select: { userId: true },
    });
    const permitidos = new Set(doNovoSetor.map((su) => su.userId));
    if (project.leadUserId) permitidos.add(project.leadUserId); // o responsável segue com o projeto
    const atuais = await prisma.projectMember.findMany({
      where:  { projectId: id },
      select: { userId: true },
    });
    const remover = atuais.filter((m) => !permitidos.has(m.userId)).map((m) => m.userId);
    if (remover.length && !Array.isArray(memberIds)) {
      await prisma.projectMember.deleteMany({ where: { projectId: id, userId: { in: remover } } });
    }
  }

  // Atualiza membros se enviado memberIds
  if (Array.isArray(memberIds)) {
    await prisma.projectMember.deleteMany({ where: { projectId: id } });
    if (memberIds.length > 0) {
      await prisma.projectMember.createMany({
        data: memberIds.map((uid: string) => ({ projectId: id, userId: uid })),
        skipDuplicates: true,
      });
    }
  }

  // O responsável sempre faz parte da equipe (acesso a projeto restrito e pontos).
  if (project.leadUserId && (leadUserId !== undefined || Array.isArray(memberIds))) {
    await prisma.projectMember.upsert({
      where:  { projectId_userId: { projectId: id, userId: project.leadUserId } },
      create: { projectId: id, userId: project.leadUserId },
      update: {},
    });
  }

  // Pessoas extras autorizadas (visibilidade restrita). Substitui o conjunto;
  // só usuários da mesma empresa-agência são aceitos.
  if (Array.isArray(accessUserIds)) {
    const valid = await prisma.user.findMany({
      where:  { id: { in: accessUserIds as string[] }, companyId: existing.setor.companyId ?? undefined },
      select: { id: true },
    });
    await prisma.projectAccessUser.deleteMany({ where: { projectId: id } });
    if (valid.length) {
      await prisma.projectAccessUser.createMany({
        data: valid.map((u) => ({ projectId: id, userId: u.id })),
        skipDuplicates: true,
      });
    }
  }

  // Gamificação (mesma regra do botão Entregar — lib/project-vigencia)
  if (becameDelivered) {
    await awardProjectDelivery({
      projectId: id, companyId: existing.setor.companyId, dueDate: existing.dueDate,
      deliveredAt: project.deliveredAt ?? new Date(), fallbackUserId: userId,
    });
  }

  // Projeto que entrega contratos: a vigência vem deles — status manual que
  // contradiz o contrato (ex.: "Entregue" com a gestão ainda ativa) é corrigido.
  if (status !== undefined) await syncProjectStatus(id);

  // Nota: NÃO penalizamos mais por empurrar dueDate de projeto. As tarefas
  // sem prazo / atrasadas no ClickUp já cobrem essa lógica via cron diário,
  // de forma mais aderente à realidade (a equipe corrige preenchendo o
  // ClickUp, não importa quantas vezes mexa no dueDate macro do projeto).

  return NextResponse.json(project);
}

// DELETE /api/projetos/[id]
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return gate.response;

  const { id } = await params;
  const role          = (session.user as any).role as string;
  const userCompanyId = (session.user as any).companyId as string | undefined;

  const project = await prisma.setorClickupList.findUnique({
    where: { id },
    include: {
      setor:       { select: { companyId: true } },
      members:     { select: { userId: true } },
      accessUsers: { select: { userId: true } },
    },
  });
  if (!project) return NextResponse.json({ error: "Projeto não encontrado" }, { status: 404 });
  if (role !== "SUPER_ADMIN" && project.setor.companyId !== userCompanyId) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }
  const viewer = await getViewer(session);
  if (!canSeeProject(viewer, {
    visibility: project.visibility,
    setorId: project.setorId,
    memberIds: project.members.map((m) => m.userId),
    accessUserIds: project.accessUsers.map((a) => a.userId),
  })) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  await prisma.setorClickupList.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
