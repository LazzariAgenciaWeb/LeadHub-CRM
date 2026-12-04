import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { assertModule } from "@/lib/billing";
import { getViewer, canSeeProject } from "@/lib/visibility";
import { sanitizeChecklist, sanitizeComments, readComments } from "@/lib/checklist";
import { Prisma } from "@/generated/prisma";
import { getClickupSettings, updateClickupTask, markClickupTaskDone, reopenClickupTask, updateClickupComment, deleteClickupComment } from "@/lib/clickup";
import { ensureEtapaClickupTask, pushTaskToClickup } from "@/lib/project-etapas";
import { CLAUDE_ASSIGNEE } from "@/lib/project-ai";
import { normalizeTags } from "@/lib/task-tags";
import { parseMinutos } from "@/lib/work-time-format";
import { cleanDependencies } from "@/lib/task-deps";
import { reopenEtapaIfCompleted } from "@/lib/etapa-status";
import { flowForStep, setClickupStatusByName } from "@/lib/task-flow";
import { effectiveFlowStatus, findStatusByName, phaseFields, type FlowStatus } from "@/lib/task-flow-shared";

// Tarefas internas (ProjectTask) só. Tarefas do ClickUp são geridas no ClickUp.

async function loadAndAuthorize(
  session: any,
  projectId: string,
  taskId: string,
) {
  const role          = session.user.role as string;
  const userCompanyId = session.user.companyId as string | undefined;

  const task = await prisma.projectTask.findUnique({
    where:   { id: taskId },
    include: {
      project: {
        include: {
          setor:       { select: { companyId: true } },
          members:     { select: { userId: true } },
          accessUsers: { select: { userId: true } },
        },
      },
    },
  });
  if (!task || task.projectId !== projectId) return { error: "Tarefa não encontrada", status: 404 as const };
  if (role !== "SUPER_ADMIN" && task.project.setor.companyId !== userCompanyId) {
    return { error: "Sem permissão", status: 403 as const };
  }
  const viewer = await getViewer(session);
  if (!canSeeProject(viewer, {
    visibility: task.project.visibility,
    setorId: task.project.setorId,
    memberIds: task.project.members.map((m) => m.userId),
    accessUserIds: task.project.accessUsers.map((a) => a.userId),
  })) {
    return { error: "Sem permissão", status: 403 as const };
  }
  return { task };
}

// GET /api/projetos/[id]/tasks/[taskId]
// Feed de ações da tarefa (ProjectTaskEvent), mais antigo primeiro.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; taskId: string }> },
) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return gate.response;

  const { id, taskId } = await params;
  const res = await loadAndAuthorize(session, id, taskId);
  if ("error" in res) return NextResponse.json({ error: res.error }, { status: res.status });

  const events = await prisma.projectTaskEvent.findMany({
    where:   { taskId },
    orderBy: { createdAt: "asc" },
    take:    300,
    select:  { id: true, type: true, fromText: true, toText: true, authorName: true, byClient: true, createdAt: true },
  });
  // Ajustes que o cliente mandou pra equipe — a linha do tempo mostra o pedido
  // de cada arte/texto e quando foi feito.
  const adjustments = await prisma.projectTaskAdjustment.findMany({
    where:   { taskId, sentAt: { not: null } },
    orderBy: { createdAt: "asc" },
    take:    200,
    select:  { id: true, round: true, authorName: true, text: true, fileId: true, fileLabel: true, sentAt: true, late: true, doneAt: true, doneByName: true },
  });
  return NextResponse.json({ events, adjustments });
}

// PATCH /api/projetos/[id]/tasks/[taskId]
// Body: { done?, title?, description?, priority?, dueDate?, assigneeId?, tags?, dependsOnIds? }
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; taskId: string }> },
) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return gate.response;

  const { id, taskId } = await params;
  const res = await loadAndAuthorize(session, id, taskId);
  if ("error" in res) return NextResponse.json({ error: res.error }, { status: res.status });

  const body = await req.json();
  const { done, title, description, priority, dueDate, startDate, assigneeId, stage, checklist, comments, awaitingClient, visibleToClient, projectServiceId, ignored, status, tags, dependsOnIds } = body;

  const data: any = {};

  // Serviço/etapa da sequência ao qual a tarefa pertence. Ao vincular, espelha o
  // nome no `stage` (fallback) pra manter os rótulos consistentes nas listas.
  // Etapa nova → a tarefa precisa virar subtarefa DELA no ClickUp (se já está
  // lá) ou subir agora pendurada nela (se ainda é só interna). `movedToEtapa`
  // guarda a etapa de destino pra resolver isso depois de gravar.
  let movedToEtapa: string | null = null;
  if (projectServiceId !== undefined) {
    if (projectServiceId) {
      const step = await prisma.projectService.findUnique({
        where: { id: String(projectServiceId) },
        select: { projectId: true, name: true, service: { select: { name: true } } },
      });
      if (!step || step.projectId !== id) {
        return NextResponse.json({ error: "Serviço inválido" }, { status: 400 });
      }
      data.projectServiceId = String(projectServiceId);
      movedToEtapa = String(projectServiceId);
      if (stage === undefined) data.stage = (step.name || step.service?.name || "").slice(0, 80) || null;
    } else {
      data.projectServiceId = null;
    }
  }

  // ── Status é a fonte única do andamento ─────────────────────────────────
  // Gravar status deriva done/completedAt/awaitingClient. E o caminho inverso
  // também vale: concluir pelo círculo ou ligar "aguardando" move o status,
  // pra nunca existirem duas verdades sobre a mesma tarefa.
  const STATUSES = ["NOVA", "EM_PRODUCAO", "AGUARDANDO_CLIENTE", "APROVADO"];
  if (status !== undefined && STATUSES.includes(status)) {
    data.status         = status;
    data.done           = status === "APROVADO";
    data.completedAt    = status === "APROVADO" ? new Date() : null;
    data.awaitingClient = status === "AGUARDANDO_CLIENTE";
  } else {
    if (done !== undefined) {
      data.done        = !!done;
      data.completedAt = done ? new Date() : null;
      data.status      = done ? "APROVADO" : "EM_PRODUCAO";
      if (done) data.awaitingClient = false;
    }
  }
  if (title !== undefined && String(title).trim()) data.title = String(title).trim();
  if (description !== undefined) data.description = description ? String(description) : null;
  if (priority !== undefined && ["LOW", "MEDIUM", "HIGH", "URGENT"].includes(priority)) data.priority = priority;
  if (dueDate !== undefined) {
    data.dueDate = dueDate ? new Date(dueDate) : null;
    // Prazo mudado à mão depois de ir pro cliente: guarda o de antes (só a 1ª vez).
    const t = res.task;
    if (t.dueDate && !t.originalDueDate && t.approvalRound > 0
        && (!(data.dueDate instanceof Date) || data.dueDate.toISOString().slice(0, 10) !== t.dueDate.toISOString().slice(0, 10))) {
      data.originalDueDate = t.dueDate;
    }
  }
  if (startDate !== undefined) data.startDate = startDate ? new Date(startDate) : null;
  if (assigneeId === CLAUDE_ASSIGNEE) {
    // Despachar pro Claude: marca a tarefa e mantém um humano como dono (quem
    // despachou, se ainda não tinha) — é pra ele que ela volta.
    if (!res.task.aiAssignedAt) data.aiAssignedAt = new Date(); // salvar de novo não "re-despacha"
    if (!res.task.assigneeId) data.assigneeId = (session.user as any)?.id ?? null;
  } else if (assigneeId !== undefined) {
    data.assigneeId = assigneeId || null;
    data.aiAssignedAt = null;
  }
  if (stage !== undefined) data.stage = stage && String(stage).trim() ? String(stage).trim().slice(0, 80) : null;
  if (checklist !== undefined) data.checklist = sanitizeChecklist(checklist) ?? Prisma.DbNull;
  if (tags !== undefined) data.tags = normalizeTags(tags);
  // Relatório do cliente: resumo em linguagem simples e tempo estimado (minutos).
  if (body.clientSummary !== undefined) data.clientSummary = String(body.clientSummary ?? "").trim().slice(0, 2000) || null;
  if (body.estimatedMinutes !== undefined) data.estimatedMinutes = parseMinutos(body.estimatedMinutes);
  if (dependsOnIds !== undefined) {
    const deps = await cleanDependencies(id, taskId, dependsOnIds);
    if (!deps.ok) return NextResponse.json({ error: deps.error }, { status: 400 });
    data.dependsOnIds = deps.ids;
  }
  if (comments !== undefined) {
    // Comentário novo leva o nome de quem escreveu (o Claude lê isso pra saber
    // quem pediu o quê). O PATCH manda o array inteiro: novo = não estava antes.
    const before = new Set(readComments(res.task.comments).map((c) => `${c.at}|${c.text}`));
    const autor = (session.user as any)?.name as string | undefined;
    const clean = sanitizeComments(comments);
    if (clean && autor) for (const c of clean) if (!c.au && !c.by && !before.has(`${c.at}|${c.text}`)) c.au = autor;
    data.comments = clean ?? Prisma.DbNull;
  }
  if (awaitingClient !== undefined && data.status === undefined) {
    data.awaitingClient = !!awaitingClient;
    data.status = awaitingClient ? "AGUARDANDO_CLIENTE" : "EM_PRODUCAO";
    if (awaitingClient) { data.done = false; data.completedAt = null; }
  }
  // ── Fluxo de status personalizado (da etapa/serviço) ─────────────────────
  // flowStatus (id ou nome) escolhe o status do fluxo e move a fase junto.
  // Mudou só a fase (círculo, "aguardando", MCP antigo) ou a etapa: o status
  // do fluxo acompanha — fica o atual se ainda servir, senão o 1º da fase.
  let flowAntes: FlowStatus | null = null;
  let flowDepois: FlowStatus | null = null;
  const flowStatusIn = body.flowStatus;
  if (flowStatusIn !== undefined || data.status !== undefined || movedToEtapa || data.projectServiceId === null) {
    const stepId = data.projectServiceId !== undefined ? data.projectServiceId : res.task.projectServiceId;
    const flowAtual = await flowForStep(res.task.projectServiceId);
    const flow = stepId === res.task.projectServiceId ? flowAtual : await flowForStep(stepId);
    flowAntes = effectiveFlowStatus(flowAtual, res.task.flowStatus, res.task.status);
    if (flowStatusIn !== undefined && flowStatusIn !== null && String(flowStatusIn).trim()) {
      const alvo = flow?.statuses.find((s) => s.id === String(flowStatusIn)) ?? (flow ? findStatusByName(flow, String(flowStatusIn)) : null);
      if (!alvo) return NextResponse.json({ error: "Status não existe no fluxo desta etapa." }, { status: 400 });
      Object.assign(data, phaseFields(alvo.phase, { keepCompletedAt: res.task.done }));
      data.flowStatus = alvo.id;
      flowDepois = alvo;
    } else {
      const fase = (data.status ?? res.task.status) as string;
      flowDepois = effectiveFlowStatus(flow, flowAntes && flow?.statuses.some((s) => s.id === flowAntes!.id) ? flowAntes.id : res.task.flowStatus, fase);
      data.flowStatus = flowDepois?.id ?? null;
    }
  }

  // Ignorar: sai da Caixa de entrada sem apagar. Restaurar = ignored:false.
  if (ignored !== undefined) data.ignoredAt = ignored ? new Date() : null;
  if (visibleToClient !== undefined) data.visibleToClient = !!visibleToClient;

  const task = await prisma.projectTask.update({
    where:   { id: taskId },
    data,
    include: { assignee: { select: { id: true, name: true } } },
  });

  // Tarefa que entrou numa etapa concluída, ou que foi reaberta, reabre a etapa.
  if (!task.done && (movedToEtapa || (res.task.done && data.done === false))) {
    await reopenEtapaIfCompleted(task.projectServiceId);
  }

  // ── Linha do tempo da tarefa (base do relatório mensal do cliente) ───────
  // Só registra o que MUDOU de fato — comparar com o valor anterior evita
  // encher o log com "salvou de novo" a cada blur do auto-save.
  {
    const autorId   = (session.user as any)?.id as string | undefined;
    const autorNome = (session.user as any)?.name as string | undefined;
    const eventos: any[] = [];
    const push = (type: string, fromText: string | null, toText: string | null) =>
      eventos.push({
        taskId, projectId: id, type, fromText, toText,
        authorId: autorId ?? null, authorName: autorNome ?? null,
      });

    if (data.status !== undefined && data.status !== res.task.status) {
      push("STATUS", res.task.status, data.status);
    }
    // Status do fluxo (nome legível) — o feed mostra este no lugar da fase.
    if (flowDepois && flowDepois.id !== flowAntes?.id) {
      push("FLOW_STATUS", flowAntes?.name ?? null, `${flowDepois.name}|${flowDepois.color}`);
    }
    if (data.aiAssignedAt instanceof Date) push("ASSIGNEE", null, "Claude (IA)");
    else if (data.aiAssignedAt === null && res.task.aiAssignedAt) push("ASSIGNEE", "Claude (IA)", task.assignee?.name ?? null);
    else if (data.assigneeId !== undefined && data.assigneeId !== res.task.assigneeId) {
      const nome = task.assignee?.name ?? null;
      push("ASSIGNEE", res.task.assigneeId ? "(anterior)" : null, nome);
    }
    if (data.dueDate !== undefined) {
      const antes = res.task.dueDate ? res.task.dueDate.toISOString().slice(0, 10) : null;
      const agora = data.dueDate instanceof Date ? data.dueDate.toISOString().slice(0, 10) : null;
      if (antes !== agora) push("DUE", antes, agora);
    }
    // Status/descrição de cada arte anexada ao andamento. Compara por id do
    // arquivo — o PATCH manda o array de comentários inteiro.
    if (comments !== undefined) {
      const mapa = (raw: unknown) => {
        const m = new Map<string, { fileName: string; status: string; note: string }>();
        for (const c of readComments(raw)) {
          for (const a of c.attachments ?? []) {
            m.set(a.id, { fileName: a.fileName, status: a.status ?? "nova", note: a.note ?? "" });
          }
        }
        return m;
      };
      const antes = mapa(res.task.comments);
      const depois = mapa(data.comments === Prisma.DbNull ? null : data.comments);
      for (const [fid, novo] of depois) {
        const velho = antes.get(fid);
        if (!velho) continue;
        if (velho.status !== novo.status) push("ATTACH_STATUS", velho.status, `${novo.status}|${novo.fileName}`);
        if (velho.note !== novo.note && novo.note) push("ATTACH_NOTE", novo.fileName, novo.note.slice(0, 500));
      }
    }
    if (eventos.length) {
      await prisma.projectTaskEvent.createMany({ data: eventos }).catch(() => {});
    }
  }

  // Interna → ClickUp (best-effort — falha no ClickUp NÃO quebra a atualização):
  //  • título/prazo/início/descritivo: reflete no update da tarefa vinculada.
  //  • concluir no LeadHub → conclui no ClickUp (seta o status de encerramento).
  const syncFields =
    data.title       !== undefined ||
    data.dueDate     !== undefined ||
    data.startDate   !== undefined ||
    data.description !== undefined;
  const syncDone   = data.done === true;  // concluir → fecha no ClickUp
  // reabrir → volta pro status aberto no ClickUp. Só quando ESTAVA concluída:
  // trocar entre status abertos não pode jogar a tarefa de volta pro 1º de lá.
  const syncReopen = data.done === false && res.task.done;
  // Fluxo personalizado: põe a tarefa no status de MESMO NOME no ClickUp. Se a
  // lista de lá não tiver esse nome, cai no concluir/reabrir de sempre.
  const syncFlow   = flowDepois && flowDepois.id !== flowAntes?.id ? flowDepois.name : null;

  // Mudou de etapa: no ClickUp isso é trocar a tarefa-mãe da subtarefa. Tarefa
  // que ainda não está no ClickUp sobe agora, já pendurada na etapa de destino.
  let newParent: string | null = null;
  if (movedToEtapa) {
    newParent = await ensureEtapaClickupTask(movedToEtapa).catch(() => null);
    if (!res.task.clickupTaskId && newParent) {
      await pushTaskToClickup(res.task.id).catch(() => null);
    }
  }
  const syncParent = !!(newParent && res.task.clickupTaskId);

  if (res.task.clickupTaskId && (syncFields || syncDone || syncReopen || syncParent || syncFlow)) {
    try {
      const settings = await getClickupSettings(res.task.project.setor.companyId);
      if (settings) {
        if (syncFields || syncParent) {
          await updateClickupTask({
            apiToken:    settings.apiToken,
            taskId:      res.task.clickupTaskId,
            ...(syncParent ? { parent: newParent! } : {}),
            name:        data.title as string | undefined,
            description: data.description !== undefined ? ((data.description as string | null) ?? "") : undefined,
            dueDate:     data.dueDate   !== undefined ? (data.dueDate   instanceof Date ? data.dueDate.getTime()   : null) : undefined,
            startDate:   data.startDate !== undefined ? (data.startDate instanceof Date ? data.startDate.getTime() : null) : undefined,
          });
        }
        const flowOk = syncFlow ? await setClickupStatusByName(settings.apiToken, res.task.clickupTaskId, syncFlow) : false;
        if (syncDone && !flowOk) {
          await markClickupTaskDone(settings.apiToken, res.task.clickupTaskId, settings.statusChamadoConcluido);
        }
        if (syncReopen && !flowOk) {
          await reopenClickupTask(settings.apiToken, res.task.clickupTaskId);
        }
      }
    } catch { /* silencioso */ }
  }

  // Comentário editado/apagado aqui que já está no ClickUp (tem cid): reflete
  // lá também — senão o ClickUp fica com o texto antigo. Best-effort.
  if (data.comments !== undefined) {
    const antes = readComments(res.task.comments).filter((c) => c.cid);
    const depois = new Map(readComments(data.comments === Prisma.DbNull ? null : data.comments).filter((c) => c.cid).map((c) => [c.cid!, c]));
    const mudados = antes.filter((c) => depois.has(c.cid!) && depois.get(c.cid!)!.text !== c.text && depois.get(c.cid!)!.text.trim());
    const apagados = antes.filter((c) => !depois.has(c.cid!));
    if (mudados.length || apagados.length) {
      try {
        const settings = await getClickupSettings(res.task.project.setor.companyId);
        if (settings?.apiToken) {
          for (const c of mudados) await updateClickupComment(settings.apiToken, c.cid!, depois.get(c.cid!)!.text);
          for (const c of apagados) await deleteClickupComment(settings.apiToken, c.cid!);
        }
      } catch { /* silencioso */ }
    }
  }

  return NextResponse.json(task);
}

// DELETE /api/projetos/[id]/tasks/[taskId]
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; taskId: string }> },
) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return gate.response;

  const { id, taskId } = await params;
  const res = await loadAndAuthorize(session, id, taskId);
  if ("error" in res) return NextResponse.json({ error: res.error }, { status: res.status });

  await prisma.projectTask.delete({ where: { id: taskId } });
  return NextResponse.json({ ok: true });
}
