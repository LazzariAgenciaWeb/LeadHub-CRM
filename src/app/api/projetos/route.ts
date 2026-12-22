import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { assertModule } from "@/lib/billing";
import { getViewer, projectVisibilityWhere } from "@/lib/visibility";
import { isValidLead } from "@/lib/project-lead";

// GET /api/projetos — lista todos os projetos visíveis ao usuário
export async function GET(req: NextRequest) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return gate.response;

  const role          = (session.user as any).role as string;
  const userCompanyId = (session.user as any).companyId as string | undefined;

  const where: any = role === "SUPER_ADMIN"
    ? {}
    : { setor: { companyId: userCompanyId } };

  // Visibilidade aberto/restrito
  const viewer = await getViewer(session);
  const visWhere = projectVisibilityWhere(viewer);
  if (visWhere) where.AND = [...(where.AND ?? []), visWhere];

  // ?clientCompanyId=X → só os projetos em aberto daquele cliente, em formato
  // enxuto (usado pelo modal "Abrir chamado" do WhatsApp pra vincular o projeto).
  const clientCompanyId = req.nextUrl.searchParams.get("clientCompanyId");
  if (clientCompanyId) {
    const projects = await prisma.setorClickupList.findMany({
      where: {
        ...where,
        clientCompanyId,
        status: { notIn: ["ENTREGUE", "CANCELADO"] },
      },
      select: {
        id: true,
        name: true,
        status: true,
        service: { select: { name: true } },
        // Etapas ativas (não concluídas), na ordem do projeto.
        serviceSteps: {
          where:   { completedAt: null },
          select:  { id: true, name: true, order: true, service: { select: { name: true } } },
          orderBy: { order: "asc" },
        },
      },
      orderBy: { name: "asc" },
    });
    return NextResponse.json({ projects });
  }

  const projects = await prisma.setorClickupList.findMany({
    where,
    include: {
      setor:         { select: { id: true, name: true, companyId: true } },
      clientCompany: { select: { id: true, name: true } },
      members:       { include: { user: { select: { id: true, name: true } } } },
    },
    orderBy: [{ status: "asc" }, { dueDate: "asc" }],
  });

  return NextResponse.json({ projects });
}

// POST /api/projetos — cria projeto novo
// Body: { setorId, name, clickupListId?, type?, description?, clientCompanyId?, dueDate?, startDate? }
// clickupListId é opcional: projetos sem ClickUp vivem só no LeadHub.
export async function POST(req: NextRequest) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return gate.response;

  const role          = (session.user as any).role as string;
  const userCompanyId = (session.user as any).companyId as string | undefined;

  const body = await req.json();
  const { setorId, name, clickupListId, type, description, clientCompanyId, dueDate, startDate, memberIds, leadUserId } = body;
  if (!setorId || !name) {
    return NextResponse.json({ error: "setorId e name obrigatórios" }, { status: 400 });
  }
  const listId = typeof clickupListId === "string" && clickupListId.trim() ? clickupListId.trim() : null;

  // Qualquer usuário só pode criar projetos para setores da própria empresa
  const setor = await prisma.setor.findUnique({ where: { id: setorId }, select: { companyId: true } });
  if (!setor) return NextResponse.json({ error: "Setor não encontrado" }, { status: 404 });
  if (role !== "SUPER_ADMIN" && setor.companyId !== userCompanyId) {
    return NextResponse.json({ error: "Sem permissão pra criar nesse setor" }, { status: 403 });
  }

  const lead = typeof leadUserId === "string" && leadUserId ? leadUserId : null;
  if (lead && !(await isValidLead(lead, setor.companyId))) {
    return NextResponse.json({ error: "Responsável inválido" }, { status: 400 });
  }

  const project = await prisma.setorClickupList.create({
    data: {
      setorId,
      clickupListId: listId,
      name,
      type:            type            ?? null,
      description:     description     ?? null,
      clientCompanyId: clientCompanyId ?? null,
      dueDate:         dueDate         ? new Date(dueDate)   : null,
      startDate:       startDate       ? new Date(startDate) : null,
      leadUserId:      lead,
    },
  });

  // Equipe do projeto — o responsável sempre faz parte dela.
  const team = [...new Set<string>([...(Array.isArray(memberIds) ? memberIds : []), ...(lead ? [lead] : [])])];
  if (team.length > 0) {
    await prisma.projectMember.createMany({
      data: team.map((userId) => ({
        projectId: project.id,
        userId,
        role: "MEMBER",
      })),
      skipDuplicates: true,
    });
  }

  return NextResponse.json(project, { status: 201 });
}
