import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { getViewer, canSeeProject } from "@/lib/visibility";
import { readChecklist, readComments } from "@/lib/checklist";
import { notFound } from "next/navigation";
import ProjectDetail from "./ProjectDetail";
import ProjectMateriais from "./ProjectMateriais";
import { CLAUDE_ASSIGNEE, CLAUDE_LABEL } from "@/lib/project-ai";
import { estimateTaskMinutes, loadWorkEstimates } from "@/lib/work-estimates";
import { flowsForSteps } from "@/lib/task-flow";
import { TeamColorsProvider } from "../TeamColors";
import { teamColors } from "@/lib/person-color";

export const dynamic = "force-dynamic";

export default async function ProjectDetailPage({
  params,
}: { params: Promise<{ id: string }> }) {
  const session = await getEffectiveSession();
  if (!session) return null;

  const { id } = await params;
  const role          = (session.user as any).role as string;
  const userCompanyId = (session.user as any).companyId as string | undefined;

  const project = await prisma.setorClickupList.findUnique({
    where: { id },
    include: {
      setor:         { select: { id: true, name: true, companyId: true } },
      clientCompany: { select: { id: true, name: true } },
      members:       { include: { user: { select: { id: true, name: true, email: true } } } },
      leadUser:      { select: { id: true, name: true } },
      accessUsers:   { select: { userId: true } },
    },
  });
  if (!project) notFound();

  const viewer = await getViewer(session);
  const allowed =
    (role === "SUPER_ADMIN" || project.setor.companyId === userCompanyId) &&
    canSeeProject(viewer, {
      visibility: project.visibility,
      setorId: project.setorId,
      memberIds: project.members.map((m) => m.userId),
      accessUserIds: project.accessUsers.map((a) => a.userId),
    });
  if (!allowed) {
    return (
      <div className="p-6">
        <p className="text-slate-500 text-sm">Sem permissão pra ver este projeto.</p>
      </div>
    );
  }

  // Lista de usuários do setor (pra adicionar como membro)
  const setorUsers = await prisma.setorUser.findMany({
    where:   { setorId: project.setor.id },
    include: { user: { select: { id: true, name: true } } },
  });

  // Setores da mesma empresa — destinos possíveis pra trocar o setor principal.
  // Projeto criado pela esteira de vendas herda o setor de quem fechou a venda,
  // então quase sempre precisa ser remanejado na mão depois.
  const companySetores = await prisma.setor.findMany({
    where:   { companyId: project.setor.companyId },
    orderBy: { name: "asc" },
    select:  { id: true, name: true },
  });

  // Segmentos já usados na empresa — os criados pela equipe aparecem como opção
  // no seletor junto dos quatro padrões.
  const segmentosUsados = await prisma.setorClickupList.findMany({
    where:    { setor: { companyId: project.setor.companyId }, type: { not: null } },
    distinct: ["type"],
    select:   { type: true },
  });

  // Etiquetas já usadas nas tarefas da empresa — viram sugestão ao etiquetar,
  // pra equipe reaproveitar "Reels" em vez de criar "reels", "Reel", "REELS"…
  const tarefasComTag = await prisma.projectTask.findMany({
    where:  { project: { setor: { companyId: project.setor.companyId } }, NOT: { tags: { isEmpty: true } } },
    select: { tags: true },
    orderBy: { updatedAt: "desc" },
    take:   3000,
  });
  const companyTags = Array.from(
    new Map(tarefasComTag.flatMap((t) => t.tags).map((t) => [t.toLowerCase(), t])).values(),
  ).sort((a, b) => a.localeCompare(b, "pt-BR"));

  // Usuários da empresa-agência (pra liberar acesso extra em projeto restrito).
  // Exclui SUPER_ADMIN (dono da plataforma, não atendente).
  const companyUsers = await prisma.user.findMany({
    where:   { companyId: project.setor.companyId, role: { not: "SUPER_ADMIN" } },
    select:  { id: true, name: true, avatarColor: true },
    orderBy: { name: "asc" },
  });

  // Últimas atividades de tarefas do ClickUp (histórico)
  const activities = await prisma.projectActivity.findMany({
    where:   { projectId: project.id },
    orderBy: { createdAt: "desc" },
    take:    30,
  });

  // Chamados agrupados neste projeto.
  const chamados = await prisma.ticket.findMany({
    where:   { projetoId: project.id },
    orderBy: [{ status: "asc" }, { dueDate: "asc" }],
    select: {
      id: true, title: true, status: true, priority: true, dueDate: true,
      clickupTaskId: true, etapaId: true,
      assignee: { select: { id: true, name: true } },
    },
  });

  // Tarefas internas do LeadHub (fora do ClickUp).
  const internalTasksRaw = await prisma.projectTask.findMany({
    where:   { projectId: project.id },
    orderBy: [{ done: "asc" }, { dueDate: "asc" }, { createdAt: "desc" }],
    include: { assignee: { select: { id: true, name: true } } },
  });
  // Materiais (links/anexos) do projeto — usados abaixo pra anexar por tarefa e
  // também passados pro ProjectMateriais (nível do projeto).
  const materials = await prisma.projectMaterial.findMany({
    where:   { projectId: project.id },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    select:  { id: true, kind: true, taskId: true, stage: true, title: true, docHtml: true, url: true, ata: true, featured: true, visibleToClient: true },
  });
  // Pai no ClickUp, por tarefa. É o que deixa "A organizar" com a cara do
  // ClickUp: a tarefa principal com as subtarefas embaixo dela.
  const parentes = await prisma.projectTaskState.findMany({
    where:  { projectId: project.id, parentTaskId: { not: null } },
    select: { taskId: true, parentTaskId: true },
  });
  const paiDe = new Map(parentes.map((p) => [p.taskId, p.parentTaskId]));
  // Quantas subtarefas cada tarefa principal tem no ClickUp. Conta TODAS, não
  // só as que sobraram na caixa — é isso que diz se a tarefa é MÃE (e portanto
  // candidata a virar etapa) mesmo quando as filhas já foram pra uma etapa.
  const nFilhasDe = new Map<string, number>();
  for (const p of parentes) {
    const pai = p.parentTaskId!;
    nFilhasDe.set(pai, (nFilhasDe.get(pai) ?? 0) + 1);
  }

  // Tempo padrão de cada tarefa pelo tipo de trabalho (relatório do cliente).
  const [estimativas, stepServico] = await Promise.all([
    loadWorkEstimates(project.setor.companyId),
    prisma.projectService.findMany({ where: { projectId: project.id }, select: { id: true, serviceId: true } }),
  ]);
  const servicoDaEtapa = new Map(stepServico.map((s) => [s.id, s.serviceId]));

  const internalTasks = internalTasksRaw.map((t) => ({
    id:           t.id,
    title:        t.title,
    description:  t.description,
    stage:        t.stage ?? null,
    tags:         t.tags ?? [],
    // Só as que ainda existem neste projeto (tarefa apagada sai da lista).
    dependsOnIds: (t.dependsOnIds ?? []).filter((d) => internalTasksRaw.some((x) => x.id === d)),
    projectServiceId: t.projectServiceId ?? null,
    checklist:    readChecklist(t.checklist),
    comments:     readComments(t.comments),
    done:         t.done,
    priority:     t.priority as string,
    startDate:    t.startDate ? t.startDate.toISOString() : null,
    dueDate:      t.dueDate ? t.dueDate.toISOString() : null,
    originalDueDate: t.originalDueDate ? t.originalDueDate.toISOString() : null,
    createdAt:    t.createdAt.toISOString(),
    updatedAt:    t.updatedAt.toISOString(),
    clickupTaskId: t.clickupTaskId ?? null,
    parentClickupTaskId: t.clickupTaskId ? (paiDe.get(t.clickupTaskId) ?? null) : null,
    subtarefasTotal: t.clickupTaskId ? (nFilhasDe.get(t.clickupTaskId) ?? 0) : 0,
    status:       (t as any).status ?? "NOVA",
    flowStatus:   t.flowStatus ?? null,
    awaitingClient: t.awaitingClient,
    visibleToClient: t.visibleToClient,
    ignored:      t.ignoredAt != null,
    // Despachada pro Claude: o seletor mostra "Claude (IA)" (o dono humano fica guardado).
    assigneeId:   t.aiAssignedAt ? CLAUDE_ASSIGNEE : (t.assigneeId ?? null),
    assigneeName: t.aiAssignedAt ? CLAUDE_LABEL : (t.assignee?.name ?? null),
    approval: t.approvalToken
      ? {
          token:        t.approvalToken,
          round:        t.approvalRound,
          sentAt:       t.approvalSentAt?.toISOString() ?? null,
          viewedAt:     t.approvalViewedAt?.toISOString() ?? null,
          lastViewAt:   t.approvalLastViewAt?.toISOString() ?? null,
          viewCount:    t.approvalViewCount,
          slidesSeen:   t.approvalSlidesSeen,
          slidesTotal:  t.approvalSlidesTotal,
          nudgeCount:   t.approvalNudgeCount,
          approvedAt:   t.approvedAt?.toISOString() ?? null,
          approvedBy:   t.approvedByName ?? null,
        }
      : null,
    materials: materials
      .filter((m) => m.taskId === t.id && m.kind !== "INLINE") // INLINE = print no descritivo
      .map((m) => ({ id: m.id, kind: m.kind, title: m.title, url: m.url })),
    clientSummary:    t.clientSummary ?? null,
    estimatedMinutes: t.estimatedMinutes ?? null,
    defaultMinutes:   estimateTaskMinutes({
      estimatedMinutes: null, tags: t.tags ?? [],
      serviceId: t.projectServiceId ? (servicoDaEtapa.get(t.projectServiceId) ?? null) : null,
    }, estimativas),
  }));

  // Tarefas abertas (snapshot do último sync). Atrasadas primeiro, depois por
  // dueDate ascendente; tarefas sem prazo caem no final. Dedup: tasks que já
  // são de um chamado deste projeto aparecem na seção de Chamados, não aqui.
  const chamadoTaskIds = new Set(chamados.map((c) => c.clickupTaskId).filter(Boolean) as string[]);
  const openTasksRaw = (await prisma.projectTaskState.findMany({
    where: { projectId: project.id, isCompleted: false },
  })).filter((t) => !chamadoTaskIds.has(t.taskId));
  const openTasks = openTasksRaw
    .map((t) => ({
      id:         t.id,
      taskId:     t.taskId,
      name:       t.name,
      statusName: t.statusName,
      dueDate:    t.dueDate ? Number(t.dueDate) : null,
    }))
    .sort((a, b) => {
      if (a.dueDate === null && b.dueDate === null) return a.name.localeCompare(b.name);
      if (a.dueDate === null) return 1;
      if (b.dueDate === null) return -1;
      return a.dueDate - b.dueDate;
    });

  // Empresas disponíveis pra vincular como cliente do projeto
  const clientCompanies = role === "SUPER_ADMIN"
    ? await prisma.company.findMany({
        orderBy: { name: "asc" },
        select:  { id: true, name: true },
      })
    : await prisma.company.findMany({
        where: {
          OR: [
            { id: userCompanyId },
            { parentCompanyId: userCompanyId },
          ],
        },
        orderBy: { name: "asc" },
        select:  { id: true, name: true },
      });

  // Catálogo de serviços da agência (dona do projeto) — pro seletor de serviço.
  const catalogServices = await prisma.service.findMany({
    where:   { companyId: project.setor.companyId },
    orderBy: [{ order: "asc" }, { name: "asc" }],
    select:  { id: true, name: true },
  });

  // Serviços em sequência deste projeto (etapas ordenadas do Gantt do cliente).
  const serviceStepsRaw = await prisma.projectService.findMany({
    where:   { projectId: project.id },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    select:  { id: true, name: true, order: true, visibleToClient: true, clickupTaskId: true, serviceId: true, completedAt: true, taskFlowId: true, driveFolderName: true, service: { select: { name: true } } },
  });
  // Fluxo de status de cada etapa (o da etapa, senão o do serviço) + os fluxos
  // da empresa, pra trocar o de uma etapa específica.
  const [fluxosDasEtapas, fluxosEmpresa] = await Promise.all([
    flowsForSteps(serviceStepsRaw.map((s) => s.id)),
    prisma.taskFlow.findMany({ where: { companyId: project.setor.companyId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
  ]);
  const serviceSteps = serviceStepsRaw.map((s) => ({
    id: s.id, order: s.order, name: s.name || s.service?.name || "Serviço",
    visibleToClient: s.visibleToClient,
    completedAt: s.completedAt?.toISOString() ?? null, // etapa concluída → aba Concluído
    flow: fluxosDasEtapas.get(s.id) ?? null, // passos personalizados das tarefas desta etapa
    taskFlowId: s.taskFlowId ?? null,         // trocado na etapa (null = o do serviço)
    driveFolderName: s.driveFolderName ?? null, // pasta das artes no Drive
    // Tarefa principal da etapa no ClickUp — a caixa usa pra reagrupar embaixo
    // da etapa as subtarefas que ainda não entraram nela.
    clickupTaskId: s.clickupTaskId ?? null,
    // Contagens REAIS da etapa (ignoradas de fora). O cabeçalho da lista usa
    // isto em vez do que está filtrado na tela — senão esconder as concluídas
    // faz uma etapa 100% pronta parecer 0/10.
    taskCount: internalTasks.filter((t) => t.projectServiceId === s.id && !t.ignored).length,
    doneCount: internalTasks.filter((t) => t.projectServiceId === s.id && !t.ignored && t.done).length,
  }));

  // Contratos do cliente (Financeiro) — os ligados definem a vigência do
  // projeto; os soltos aparecem pra ligar, com sugestão pelo serviço das etapas.
  const contractsRaw = await prisma.clientService.findMany({
    where: project.clientCompanyId
      ? { OR: [{ projectId: project.id }, { clientCompanyId: project.clientCompanyId }] }
      : { projectId: project.id },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    select: {
      id: true, label: true, status: true, isRecurring: true, billingCycle: true, startedAt: true, endedAt: true,
      serviceId: true, projectId: true, service: { select: { name: true } }, project: { select: { name: true } },
    },
  });
  const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const stepSvcIds = new Set([...serviceStepsRaw.map((s) => s.serviceId), (project as any).serviceId].filter(Boolean));
  const stepNames = new Set(serviceStepsRaw.map((s) => norm(s.service?.name || s.name || "")).filter(Boolean));
  const statusOrder = ["ATIVO", "EM_IMPLANTACAO", "PAUSADO", "ENCERRADO"];
  const contracts = contractsRaw
    .map((c) => ({
      id: c.id, label: c.label, status: c.status, isRecurring: c.isRecurring, billingCycle: c.billingCycle,
      startedAt: c.startedAt?.toISOString() ?? null, endedAt: c.endedAt?.toISOString() ?? null,
      service: c.service?.name ?? null, projectId: c.projectId, projectName: c.project?.name ?? null,
      suggested: c.status !== "ENCERRADO" && (
        (!!c.serviceId && stepSvcIds.has(c.serviceId)) || stepNames.has(norm(c.label)) || (!!c.service && stepNames.has(norm(c.service.name)))
      ),
    }))
    .sort((a, b) => statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status));

  // Materiais do projeto (documentos/links/vídeos/anexos), opcionalmente por tarefa.
  return (
    <TeamColorsProvider colors={teamColors(companyUsers)}>
    <ProjectDetail
      project={project as any}
      availableUsers={setorUsers.map((su) => su.user)}
      companyUsers={companyUsers}
      companySetores={companySetores}
      companySegments={segmentosUsados.map((x) => x.type as string)}
      companyTags={companyTags}
      companyFlows={fluxosEmpresa}
      accessUserIds={project.accessUsers.map((a) => a.userId)}
      activities={activities}
      clientCompanies={clientCompanies}
      openTasks={openTasks}
      internalTasks={internalTasks}
      catalogServices={catalogServices}
      serviceSteps={serviceSteps}
      currentServiceId={(project as any).serviceId ?? null}
      chamados={chamados.map((c) => ({
        id:           c.id,
        title:        c.title,
        status:       c.status,
        priority:     c.priority as string,
        dueDate:      c.dueDate ? c.dueDate.toISOString() : null,
        assigneeName: c.assignee?.name ?? null,
        etapaId:      c.etapaId ?? null,
      }))}
      materials={materials}
      publicToken={project.publicToken ?? null}
      contracts={contracts}
    />
    </TeamColorsProvider>
  );
}
