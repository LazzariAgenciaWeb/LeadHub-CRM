import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma";
import { type ToolDef, ok, fail, appUrl, fmtDate, parseDate } from "./types";
import { readComments, sanitizeComments, readChecklist, sanitizeChecklist, type TaskComment, type ChecklistItem } from "@/lib/checklist";
import {
  getClickupSettings, updateClickupTask, markClickupTaskDone, reopenClickupTask,
  addCommentToClickupTask, fetchClickupTaskComments, clickupTaskUrl,
} from "@/lib/clickup";
import { CLAUDE_LABEL } from "@/lib/project-ai";
import {
  createEtapa, listEtapas, etapaLabel, ensureEtapaClickupTask, pushTaskToClickup,
} from "@/lib/project-etapas";
import { syncProjectFromClickup } from "@/lib/project-sync";
import { generateImageForTask } from "@/lib/task-image";
import { listImageModels, configuredProviders, isRatio, RATIOS, type Ratio } from "@/lib/image-gen";
import { storageEnabled } from "@/lib/storage/s3";
import { awardProjectDelivery, syncProjectStatus } from "@/lib/project-vigencia";
import { DEFAULT_SEGMENTS, normalizeSegment, segmentLabel } from "@/lib/project-segments";
import { normalizeTags, sameTag } from "@/lib/task-tags";
import { cleanDependencies } from "@/lib/task-deps";
import { reopenEtapaIfCompleted } from "@/lib/etapa-status";
import { flowForStep, flowsForSteps, setClickupStatusByName } from "@/lib/task-flow";
import { effectiveFlowStatus, findStatusByName, phaseFields, PHASE_LABEL, type FlowStatus } from "@/lib/task-flow-shared";

/**
 * Etapas e tarefas de projeto pelo assistente.
 *
 * Etapa é a tarefa PRINCIPAL do ClickUp (o mês, a fase) e tarefa de etapa é
 * SUBTAREFA dela — então criar etapa aqui cria a tarefa principal lá, e tarefa
 * criada dentro de uma etapa sobe pendurada nela em vez de ficar solta na raiz
 * da lista. Projeto sem lista do ClickUp funciona igual, só sem espelho.
 *
 * Dispara a MESMA sincronização que as telas: título/descrição/prazo/início via
 * update, concluir/reabrir via status, comentário via comment, e troca de etapa
 * trocando a tarefa-mãe da subtarefa.
 */

const STATUSES = ["NOVA", "EM_PRODUCAO", "AGUARDANDO_CLIENTE", "APROVADO"] as const;
const STATUS_LABEL: Record<string, string> = {
  NOVA: "nova", EM_PRODUCAO: "em produção", AGUARDANDO_CLIENTE: "aguardando cliente", APROVADO: "aprovada",
};

/** Projeto da empresa do usuário, ou null. Todo escopo passa por aqui. */
async function loadProject(projetoId: string, companyId: string) {
  return prisma.setorClickupList.findFirst({
    where:  { id: projetoId, setor: { companyId } },
    select: { id: true, name: true, clickupListId: true, setor: { select: { companyId: true } } },
  });
}

/** Tarefa da empresa do usuário, com o que o sync precisa. */
async function loadTask(id: string, companyId: string) {
  return prisma.projectTask.findFirst({
    where: { id, project: { setor: { companyId } } },
    select: {
      id: true, title: true, description: true, status: true, done: true, dueDate: true,
      comments: true, clickupTaskId: true, projectServiceId: true, assigneeId: true, aiAssignedAt: true, flowStatus: true,
      project: {
        select: { id: true, name: true, clickupListId: true, setor: { select: { companyId: true } } },
      },
      projectService: { select: { id: true, name: true, service: { select: { name: true } } } },
    },
  });
}

function trecho(s: string | null | undefined, n = 200): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function taskLink(projectId: string, taskId: string) {
  return appUrl(`/projetos/${projectId}?tarefa=${taskId}`);
}

/** Autor legível de um comentário do andamento. */
function autorDe(c: TaskComment): string {
  return c.au ?? (c.by === "client" ? "cliente" : "equipe");
}

/** "claude" (ou "ia") no lugar de um id de usuário = despachado pro Claude. */
function isClaude(v: string | undefined | null): boolean {
  return !!v && /^(claude|ia|__claude__)$/i.test(v.trim());
}

export const listarEtapasProjeto: ToolDef<{ projetoId: string }> = {
  name: "listar_etapas_projeto",
  description:
    "Lista as etapas de um projeto na ordem (use listar_projetos pra achar o projetoId). Retorna id, nome, ordem, se a etapa está concluída, quantas tarefas abertas e concluídas cada etapa tem e o fluxo de status personalizado da etapa (passos, com a fase de cada um) quando houver — use o NOME do passo no status de atualizar_tarefa_projeto. O id daqui é o etapaId usado em criar_tarefa_projeto, listar_tarefas_projeto e atualizar_tarefa_projeto.",
  input_schema: {
    type: "object",
    properties: { projetoId: { type: "string" } },
    required: ["projetoId"],
  },
  run: async ({ projetoId }, ctx) => {
    const project = await loadProject(projetoId, ctx.companyId);
    if (!project) return fail("Projeto não encontrado. Use listar_projetos pra conferir o projetoId.");

    const etapasRaw = await listEtapas(project.id);
    const fluxos = await flowsForSteps(etapasRaw.map((e) => e.id));
    const etapas = etapasRaw.map((e) => {
      const f = fluxos.get(e.id);
      return { ...e, fluxo: f ? { nome: f.name, passos: f.statuses.map((x) => `${x.name} (${PHASE_LABEL[x.phase]})`) } : null };
    });
    if (etapas.length === 0) {
      return ok(
        `O projeto "${project.name}" ainda não tem etapas. Use criar_etapa_projeto pra criar a primeira (ex.: "Novembro/2026").`,
        { data: [], link: appUrl(`/projetos/${project.id}`) },
      );
    }

    const lines = etapas.map((e, i) =>
      `${String(i + 1).padStart(2, "0")}. ${e.label} · id=${e.id} · ordem ${e.order}${e.completedAt ? ` · ✓ ETAPA CONCLUÍDA em ${fmtDate(e.completedAt)}` : ""} · ${e.abertas} aberta(s), ${e.feitas} concluída(s)` +
      (e.clickupTaskId ? "" : " · sem tarefa principal no ClickUp") +
      (e.fluxo ? `\n    🔀 fluxo "${e.fluxo.nome}": ${e.fluxo.passos.join(" → ")}` : ""),
    );
    return ok(
      `Etapas de "${project.name}":\n${lines.join("\n")}`,
      { data: etapas, link: appUrl(`/projetos/${project.id}`) },
    );
  },
};

export const criarEtapaProjeto: ToolDef<{ projetoId: string; nome: string; ordem?: number }> = {
  name: "criar_etapa_projeto",
  description:
    "Cria uma etapa num projeto (use listar_projetos pra achar o projetoId). Etapa é a tarefa PRINCIPAL do mês/fase: quando o projeto tem lista no ClickUp, ela é criada lá e as tarefas da etapa entram como subtarefas dela. ordem opcional (default: última). Idempotente: se já existe etapa com esse nome, devolve a existente sem duplicar.",
  input_schema: {
    type: "object",
    properties: {
      projetoId: { type: "string" },
      nome: { type: "string", description: 'Nome da etapa, ex.: "Novembro/2026"' },
      ordem: { type: "number", description: "Posição na sequência. Omita pra entrar como última." },
    },
    required: ["projetoId", "nome"],
  },
  mutating: true,
  run: async (input, ctx) => {
    const project = await loadProject(input.projetoId, ctx.companyId);
    if (!project) return fail("Projeto não encontrado. Use listar_projetos pra conferir o projetoId.");
    const nome = (input.nome ?? "").trim();
    if (!nome) return fail("Informe o nome da etapa.");

    const { etapa, created } = await createEtapa({
      projectId: project.id,
      name: nome,
      ...(input.ordem !== undefined ? { order: Number(input.ordem) } : {}),
    });

    const espelho = etapa.clickupTaskId
      ? " · tarefa principal criada no ClickUp"
      : project.clickupListId
        ? " · sem espelho no ClickUp (não foi possível criar a tarefa principal agora)"
        : " · projeto só no GoHub, sem ClickUp";

    return ok(
      created
        ? `Etapa "${etapa.label}" criada no projeto "${project.name}" · id=${etapa.id} · ordem ${etapa.order}${espelho}`
        : `A etapa "${etapa.label}" já existia neste projeto — devolvendo a existente, sem duplicar · id=${etapa.id} · ordem ${etapa.order}`,
      { data: { id: etapa.id, label: etapa.label, order: etapa.order, clickupTaskId: etapa.clickupTaskId, created },
        link: appUrl(`/projetos/${project.id}`) },
    );
  },
};

export const listarTarefasProjeto: ToolDef<{
  projetoId?: string; assigneeId?: string; etapaId?: string; status?: string; query?: string; venceAte?: string; etiqueta?: string;
}> = {
  name: "listar_tarefas_projeto",
  description:
    "Lista tarefas de projeto. Com projetoId: as tarefas daquele projeto. Sem projetoId: em todos os projetos da empresa, filtrando por responsável — assigneeId='claude' traz as tarefas DESPACHADAS PRO CLAUDE (IA) pra ele executar; ou um id de listar_usuarios. Informe ao menos projetoId, assigneeId, query ou etiqueta. Outros filtros: etapa (etapaId), status (abertas | concluidas | todas — default abertas), trecho do título (query), prazo máximo (venceAte, ISO 8601), etiqueta (ex.: Reels). Retorna id, título, cliente, projeto, etapa, etiquetas, checklist (itens numerados com n, item e feito — use checklist_tarefa_projeto pra mexer), dependências (dependeDe = ids; aguardando = as que ainda não foram concluídas), status, responsável, prazo, link da tarefa no GoHub, link do ClickUp, começo da descrição e os 3 últimos comentários (com autor e data — o pedido do Diego costuma vir num comentário; use listar_comentarios_tarefa_projeto pra ver todos).",
  input_schema: {
    type: "object",
    properties: {
      projetoId: { type: "string", description: "Opcional se assigneeId ou query vier" },
      assigneeId: { type: "string", description: "'claude' = tarefas despachadas pro Claude (IA); ou id de usuário (listar_usuarios)" },
      etapaId: { type: "string", description: "Só as tarefas desta etapa (de listar_etapas_projeto)" },
      status: { type: "string", enum: ["abertas", "concluidas", "todas"] },
      query: { type: "string", description: "Trecho do título" },
      venceAte: { type: "string", description: "Só tarefas com prazo até esta data (ISO 8601)" },
      etiqueta: { type: "string", description: "Só tarefas com esta etiqueta (ex.: Reels)" },
    },
  },
  run: async (input, ctx) => {
    if (!input.projetoId && !input.assigneeId && !input.query && !input.etiqueta) {
      return fail("Informe projetoId, assigneeId (ex.: 'claude'), query ou etiqueta.");
    }
    const project = input.projetoId ? await loadProject(input.projetoId, ctx.companyId) : null;
    if (input.projetoId && !project) return fail("Projeto não encontrado. Use listar_projetos pra conferir o projetoId.");

    if (input.etapaId) {
      const etapa = await prisma.projectService.findUnique({
        where: { id: input.etapaId }, select: { projectId: true },
      });
      if (!etapa || (project && etapa.projectId !== project.id)) {
        return fail(`A etapa ${input.etapaId} não pertence a esse projeto. Use listar_etapas_projeto pra pegar o etapaId certo.`);
      }
    }

    const venceAte = input.venceAte ? parseDate(input.venceAte) : null;
    if (input.venceAte && !venceAte) return fail("venceAte inválido — use ISO 8601 (ex.: 2026-11-30T23:59:00-03:00).");

    // Etiqueta: acha no banco as grafias já gravadas que batem (sem diferenciar
    // maiúscula/acento — "reels" acha "Reels") e filtra por elas. Filtrar depois
    // do take perdia tarefa em projeto grande.
    const etiqueta = normalizeTags(input.etiqueta ?? "")[0] ?? null;
    let grafias: string[] = [];
    if (etiqueta) {
      const comTag = await prisma.projectTask.findMany({
        where:  { ...(project ? { projectId: project.id } : { project: { setor: { companyId: ctx.companyId } } }), NOT: { tags: { isEmpty: true } } },
        select: { tags: true },
      });
      grafias = Array.from(new Set(comTag.flatMap((t) => t.tags).filter((x) => sameTag(x, etiqueta))));
      if (grafias.length === 0) return ok(`Nenhuma tarefa com a etiqueta "${etiqueta}".`, { data: [] });
    }

    const paraClaude = isClaude(input.assigneeId);
    const status = input.status ?? "abertas";
    const rows = await prisma.projectTask.findMany({
      where: {
        ...(project ? { projectId: project.id } : { project: { setor: { companyId: ctx.companyId } } }),
        ignoredAt: null,
        ...(paraClaude ? { aiAssignedAt: { not: null } } : input.assigneeId ? { assigneeId: input.assigneeId, aiAssignedAt: null } : {}),
        ...(input.etapaId ? { projectServiceId: input.etapaId } : {}),
        ...(status === "abertas" ? { done: false } : status === "concluidas" ? { done: true } : {}),
        ...(input.query ? { title: { contains: input.query, mode: "insensitive" } } : {}),
        ...(venceAte ? { dueDate: { lte: venceAte } } : {}),
        ...(grafias.length ? { tags: { hasSome: grafias } } : {}),
      },
      select: {
        id: true, title: true, description: true, status: true, done: true, dueDate: true, tags: true, dependsOnIds: true, checklist: true,
        clickupTaskId: true, aiAssignedAt: true, comments: true, flowStatus: true, projectServiceId: true,
        assignee: { select: { name: true } },
        project: { select: { id: true, name: true, clientCompany: { select: { id: true, name: true } } } },
        projectService: { select: { id: true, name: true, service: { select: { name: true } } } },
      },
      orderBy: [{ done: "asc" }, { dueDate: "asc" }, { createdAt: "asc" }],
      take: 60,
    });

    const onde = project ? `em "${project.name}"` : paraClaude ? "despachada(s) pro Claude" : "nos projetos";
    if (rows.length === 0) {
      return ok(
        `Nenhuma tarefa ${status === "todas" ? "" : status + " "}${onde}${input.etapaId ? " nessa etapa" : ""}.`,
        { data: [], ...(project ? { link: appUrl(`/projetos/${project.id}`) } : {}) },
      );
    }

    // Dependências ainda não concluídas (só aviso — não trava a tarefa).
    const depIds = Array.from(new Set(rows.flatMap((t) => t.dependsOnIds)));
    const depRows = depIds.length
      ? await prisma.projectTask.findMany({ where: { id: { in: depIds } }, select: { id: true, title: true, done: true } })
      : [];
    const depById = new Map(depRows.map((d) => [d.id, d]));
    const fluxos = await flowsForSteps(rows.map((t) => t.projectServiceId ?? "").filter(Boolean));

    const data = rows.map((t) => {
      const passo = effectiveFlowStatus(t.projectServiceId ? fluxos.get(t.projectServiceId) : null, t.flowStatus, t.status);
      const comentarios = readComments(t.comments).slice(-3).map((c) => ({ autor: autorDe(c), data: c.at, texto: trecho(c.text, 400) }));
      return {
        id: t.id, titulo: t.title,
        cliente: t.project.clientCompany?.name ?? null, clienteId: t.project.clientCompany?.id ?? null,
        projeto: t.project.name, projetoId: t.project.id,
        etapa: t.projectService ? etapaLabel(t.projectService) : null, etapaId: t.projectService?.id ?? null,
        etiquetas: t.tags,
        checklist: readChecklist(t.checklist).map((c, i) => ({ n: i + 1, item: c.text, feito: c.done })),
        dependeDe: t.dependsOnIds.filter((id) => depById.has(id)),
        aguardando: t.done ? [] : t.dependsOnIds.map((id) => depById.get(id)).filter((d) => d && !d.done).map((d) => ({ id: d!.id, titulo: d!.title })),
        status: t.status, statusFluxo: passo?.name ?? null, concluida: t.done, prazo: t.dueDate,
        responsavel: t.aiAssignedAt ? CLAUDE_LABEL : (t.assignee?.name ?? null),
        dono: t.assignee?.name ?? null, comClaudeDesde: t.aiAssignedAt,
        link: taskLink(t.project.id, t.id),
        clickupTaskId: t.clickupTaskId, clickupUrl: t.clickupTaskId ? clickupTaskUrl(t.clickupTaskId) : null,
        descricao: trecho(t.description, 300) || null,
        ultimosComentarios: comentarios,
      };
    });

    const lines = data.map((t) =>
      `- ${t.titulo} · id=${t.id}` +
      `\n    ${t.cliente ?? "sem cliente"} › ${t.projeto} › ${t.etapa ?? "sem etapa"}${t.etiquetas.length ? ` · 🏷 ${t.etiquetas.join(", ")}` : ""} · ${t.statusFluxo ?? STATUS_LABEL[t.status] ?? t.status}` +
      (t.aguardando.length ? ` · ⏳ aguardando: ${t.aguardando.map((d) => d.titulo).join(" · ")}` : "") +
      (t.checklist.length ? ` · ☑ checklist ${t.checklist.filter((c) => c.feito).length}/${t.checklist.length}` : "") +
      ` · ${t.responsavel ?? "sem responsável"}${t.comClaudeDesde ? ` (dono: ${t.dono ?? "—"})` : ""} · prazo ${fmtDate(t.prazo)}` +
      `\n    ${t.link}${t.clickupUrl ? ` · ClickUp ${t.clickupUrl}` : " · só no GoHub"}` +
      (t.descricao ? `\n    ${t.descricao}` : "") +
      t.ultimosComentarios.map((c) => `\n    💬 ${c.autor} ${fmtDate(new Date(c.data))}: ${c.texto}`).join(""),
    );
    return ok(
      `${rows.length} tarefa(s) ${onde}:\n${lines.join("\n")}`,
      { data, ...(project ? { link: appUrl(`/projetos/${project.id}`) } : {}) },
    );
  },
};

export const listarComentariosTarefaProjeto: ToolDef<{ id: string }> = {
  name: "listar_comentarios_tarefa_projeto",
  description:
    "Todos os comentários/andamentos de uma tarefa de projeto (id de listar_tarefas_projeto), em ordem cronológica, com autor e data. Junta o andamento do GoHub com os comentários do ClickUp (lidos agora, se a tarefa está lá). É onde vem o pedido do Diego quando ele despacha a tarefa pro Claude.",
  input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  run: async ({ id }, ctx) => {
    const task = await loadTask(id, ctx.companyId);
    if (!task) return fail("Tarefa não encontrada. Use listar_tarefas_projeto pra pegar o id.");

    type Linha = { autor: string; data: string; texto: string; origem: "GoHub" | "ClickUp"; cid?: string };
    const local: Linha[] = readComments(task.comments).map((c) => ({ autor: autorDe(c), data: c.at, texto: c.text, origem: "GoHub", cid: c.cid }));
    let remoto: Linha[] = [];
    if (task.clickupTaskId) {
      const settings = await getClickupSettings(task.project.setor.companyId).catch(() => null);
      if (settings?.apiToken) {
        const vistos = new Set(local.map((c) => c.cid).filter(Boolean));
        const textos = new Set(local.map((c) => c.texto.trim()));
        const cu = await fetchClickupTaskComments(settings.apiToken, task.clickupTaskId);
        remoto = cu
          .filter((c) => !(c.cid && vistos.has(c.cid)) && !textos.has(c.text.trim()))
          .map((c) => ({ autor: c.au ?? "ClickUp", data: c.at, texto: c.text, origem: "ClickUp" as const, cid: c.cid }));
        // O GoHub guarda o autor que o ClickUp informa — preenche os antigos que vieram sem.
        const autorPorCid = new Map(cu.filter((c) => c.cid && c.au).map((c) => [c.cid!, c.au!]));
        for (const l of local) if (l.autor === "equipe" && l.cid && autorPorCid.has(l.cid)) l.autor = autorPorCid.get(l.cid)!;
      }
    }
    const todos = [...local, ...remoto].sort((a, b) => new Date(a.data).getTime() - new Date(b.data).getTime());
    if (!todos.length) return ok(`"${task.title}" ainda não tem comentários.`, { data: [], link: taskLink(task.project.id, task.id) });
    return ok(
      `${todos.length} comentário(s) em "${task.title}":\n` +
      todos.map((c) => `- ${fmtDate(new Date(c.data))} · ${c.autor}${c.origem === "ClickUp" ? " (ClickUp)" : ""}: ${c.texto}`).join("\n"),
      { data: todos.map(({ cid, ...c }) => c), link: taskLink(task.project.id, task.id) },
    );
  },
};

export const atualizarTarefaProjeto: ToolDef<{
  id: string; status?: string; dueDate?: string | null; assigneeId?: string;
  etapaId?: string; title?: string; description?: string; etiquetas?: string[]; adicionarEtiquetas?: string[]; removerEtiquetas?: string[]; dependeDe?: string[];
}> = {
  name: "atualizar_tarefa_projeto",
  description:
    "Atualiza uma tarefa de projeto (id de listar_tarefas_projeto). Só mexe nos campos enviados. status: NOVA, EM_PRODUCAO, AGUARDANDO_CLIENTE ou APROVADO (APROVADO conclui; qualquer outro reabre) — ou, quando a etapa tem fluxo de status personalizado (listar_etapas_projeto mostra os passos), o NOME do passo (ex.: 'Criação de arte', 'Agendada', 'Publicada / Finalizada'); a fase vem junto e o ClickUp recebe o status de mesmo nome. dueDate em ISO 8601 com fuso -03:00, null remove o prazo. etapaId move de etapa (de listar_etapas_projeto) — no ClickUp a tarefa passa a ser subtarefa da tarefa principal dessa etapa. assigneeId='claude' despacha pro Claude (IA); um id de usuário (listar_usuarios) devolve pra essa pessoa e tira do Claude — ao terminar, devolva pro dono (campo dono de listar_tarefas_projeto). Etiquetas: adicionarEtiquetas/removerEtiquetas somam ou tiram sem mexer nas outras; etiquetas substitui a lista inteira ([] limpa). Etiqueta só existe no GoHub. dependeDe: ids de tarefas DO MESMO PROJETO que precisam estar concluídas antes desta (ex.: agendar post depende de 'acesso às mídias') — substitui a lista, [] limpa; só gera aviso 'aguardando', não trava, e não vai pro ClickUp. No ClickUp refletem: título, descrição, prazo, etapa, concluir (APROVADO), reabrir e o passo do fluxo (quando a lista do ClickUp tem um status com o mesmo nome). NÃO refletem: responsável (o Claude só existe no GoHub) e as fases intermediárias sem fluxo (NOVA/EM_PRODUCAO/AGUARDANDO_CLIENTE).",
  input_schema: {
    type: "object",
    properties: {
      id: { type: "string" },
      status: { type: "string", description: "NOVA | EM_PRODUCAO | AGUARDANDO_CLIENTE | APROVADO, ou o NOME de um passo do fluxo da etapa (ex.: 'Agendada')" },
      dueDate: { type: ["string", "null"], description: "ISO 8601 com fuso -03:00. null remove o prazo." },
      assigneeId: { type: "string", description: "'claude' = despacha pro Claude (IA); id de usuário (listar_usuarios) = devolve pra ele" },
      etapaId: { type: "string", description: "Etapa de destino (de listar_etapas_projeto)" },
      title: { type: "string" },
      description: { type: "string" },
      etiquetas: { type: "array", items: { type: "string" }, description: "Substitui TODAS as etiquetas ([] limpa)" },
      adicionarEtiquetas: { type: "array", items: { type: "string" }, description: "Soma estas etiquetas às que a tarefa já tem" },
      removerEtiquetas: { type: "array", items: { type: "string" }, description: "Tira estas etiquetas" },
      dependeDe: { type: "array", items: { type: "string" }, description: "Ids das tarefas (mesmo projeto) que precisam estar concluídas antes. Substitui; [] limpa." },
    },
    required: ["id"],
  },
  mutating: true,
  run: async (input, ctx) => {
    const task = await loadTask(input.id, ctx.companyId);
    if (!task) return fail("Tarefa não encontrada. Use listar_tarefas_projeto pra pegar o id.");

    const data: Prisma.ProjectTaskUpdateInput = {};
    const mudou: string[] = [];

    if (input.etiquetas !== undefined || input.adicionarEtiquetas !== undefined || input.removerEtiquetas !== undefined) {
      const atual = await prisma.projectTask.findUnique({ where: { id: task.id }, select: { tags: true } });
      const base = input.etiquetas !== undefined ? normalizeTags(input.etiquetas) : (atual?.tags ?? []);
      const tirar = normalizeTags(input.removerEtiquetas);
      const next = normalizeTags([...base.filter((t) => !tirar.some((x) => sameTag(x, t))), ...normalizeTags(input.adicionarEtiquetas)]);
      data.tags = next;
      mudou.push(next.length ? `etiquetas → ${next.join(", ")}` : "etiquetas removidas");
    }
    if (input.dependeDe !== undefined) {
      const deps = await cleanDependencies(task.project.id, task.id, input.dependeDe);
      if (!deps.ok) return fail(deps.error);
      data.dependsOnIds = deps.ids;
      mudou.push(deps.ids.length ? `depende de ${deps.ids.length} tarefa(s)` : "dependências removidas");
    }

    if (input.title !== undefined) {
      const t = input.title.trim();
      if (!t) return fail("title não pode ficar vazio.");
      data.title = t; mudou.push(`título → "${t}"`);
    }
    if (input.description !== undefined) {
      data.description = input.description.trim() || null;
      mudou.push("descrição atualizada");
    }
    if (input.dueDate !== undefined) {
      if (input.dueDate === null) { data.dueDate = null; mudou.push("prazo removido"); }
      else {
        const d = parseDate(input.dueDate);
        if (!d) return fail("dueDate inválido — use ISO 8601 (ex.: 2026-11-30T18:00:00-03:00) ou null pra remover.");
        data.dueDate = d; mudou.push(`prazo → ${fmtDate(d)}`);
      }
    }
    if (isClaude(input.assigneeId)) {
      if (!task.aiAssignedAt) data.aiAssignedAt = new Date();
      if (!task.assigneeId) data.assignee = { connect: { id: ctx.userId } };
      mudou.push(`responsável → ${CLAUDE_LABEL}`);
    } else if (input.assigneeId !== undefined) {
      const u = await prisma.user.findFirst({
        where: { id: input.assigneeId, companyId: ctx.companyId }, select: { id: true, name: true },
      });
      if (!u) return fail("assigneeId não é um usuário da sua empresa. Use listar_usuarios.");
      data.assignee = { connect: { id: u.id } }; data.aiAssignedAt = null;
      mudou.push(`responsável → ${u.name}${task.aiAssignedAt ? " (saiu do Claude)" : ""}`);
    }
    // Fluxo da etapa (a de destino, se está mudando de etapa).
    const etapaFinal = input.etapaId ?? task.projectServiceId;
    const flow = (input.status !== undefined || input.etapaId !== undefined) ? await flowForStep(etapaFinal) : null;
    const flowAntes = effectiveFlowStatus(await flowForStep(task.projectServiceId), task.flowStatus, task.status);
    let flowDepois: FlowStatus | null = null;
    let novaFase: string = task.status;
    if (input.status !== undefined) {
      const st = String(input.status).trim();
      const base = st.toUpperCase();
      if ((STATUSES as readonly string[]).includes(base)) {
        // status é a fonte única: done/completedAt/awaitingClient derivam dele.
        Object.assign(data, phaseFields(base as (typeof STATUSES)[number]));
        novaFase = base;
        mudou.push(`status → ${STATUS_LABEL[base]}`);
      } else {
        const alvo = flow ? findStatusByName(flow, st) : null;
        if (!alvo) {
          return fail(flow
            ? `"${st}" não é um passo do fluxo "${flow.name}". Passos: ${flow.statuses.map((x) => x.name).join(" · ")}. Ou use ${STATUSES.join(", ")}.`
            : `status inválido. Esta etapa não tem fluxo personalizado — use um de: ${STATUSES.join(", ")}.`);
        }
        Object.assign(data, phaseFields(alvo.phase, { keepCompletedAt: task.done }));
        data.flowStatus = alvo.id;
        flowDepois = alvo;
        novaFase = alvo.phase;
        mudou.push(`status → ${alvo.name}`);
      }
    }
    if (!flowDepois && (input.status !== undefined || input.etapaId !== undefined)) {
      // Mudou só a fase (ou a etapa): o passo do fluxo acompanha.
      flowDepois = effectiveFlowStatus(flow, flowAntes?.id ?? task.flowStatus, novaFase);
      data.flowStatus = flowDepois?.id ?? null;
    }
    const flowMudou = !!flowDepois && flowDepois.id !== flowAntes?.id;

    let novaEtapa: { id: string; label: string; clickupTaskId: string | null } | null = null;
    if (input.etapaId !== undefined) {
      const etapa = await prisma.projectService.findUnique({
        where:  { id: input.etapaId },
        select: { id: true, projectId: true, name: true, clickupTaskId: true, service: { select: { name: true } } },
      });
      if (!etapa || etapa.projectId !== task.project.id) {
        return fail(`A etapa ${input.etapaId} não pertence ao projeto "${task.project.name}". Use listar_etapas_projeto pra pegar o etapaId certo.`);
      }
      const label = etapaLabel(etapa);
      data.projectService = { connect: { id: etapa.id } };
      data.stage = label.slice(0, 80) || null;
      novaEtapa = { id: etapa.id, label, clickupTaskId: etapa.clickupTaskId };
      mudou.push(`etapa → ${label}`);
    }

    if (mudou.length === 0) return fail("Nada pra atualizar — envie ao menos um campo.");

    await prisma.projectTask.update({ where: { id: task.id }, data });
    // Entrou numa etapa concluída, ou foi reaberta: a etapa reabre junto.
    if (data.done !== true && (novaEtapa || (task.done && data.done === false))) {
      await reopenEtapaIfCompleted(novaEtapa?.id ?? task.projectServiceId);
    }

    // Histórico da tarefa, igual a tela grava.
    const eventos: { projectId: string; taskId: string; type: string; fromText?: string | null; toText?: string | null }[] = [];
    if (input.status !== undefined && novaFase !== task.status) {
      eventos.push({ projectId: task.project.id, taskId: task.id, type: "STATUS", fromText: task.status, toText: novaFase });
    }
    if (flowMudou) {
      eventos.push({ projectId: task.project.id, taskId: task.id, type: "FLOW_STATUS", fromText: flowAntes?.name ?? null, toText: `${flowDepois!.name}|${flowDepois!.color}` });
    }
    if (input.assigneeId !== undefined) {
      const para = isClaude(input.assigneeId) ? "Claude (IA)" : mudou.find((m) => m.startsWith("responsável"))?.replace(/^responsável → /, "") ?? null;
      eventos.push({ projectId: task.project.id, taskId: task.id, type: "ASSIGNEE", fromText: task.aiAssignedAt ? "Claude (IA)" : null, toText: para });
    }
    if (input.dueDate !== undefined) {
      eventos.push({
        projectId: task.project.id, taskId: task.id, type: "DUE",
        fromText: task.dueDate ? task.dueDate.toISOString().slice(0, 10) : null,
        toText: data.dueDate instanceof Date ? data.dueDate.toISOString().slice(0, 10) : null,
      });
    }
    if (eventos.length) {
      await prisma.projectTaskEvent.createMany({
        data: eventos.map((e) => ({ ...e, authorId: ctx.userId, authorName: ctx.userName })),
      }).catch(() => {});
    }

    // ── ClickUp: a mesma sincronização das telas ────────────────────────────
    const avisos: string[] = [];
    let clickupTaskId = task.clickupTaskId;

    // Entrou numa etapa e ainda não estava no ClickUp: sobe agora, já como
    // subtarefa da tarefa principal da etapa.
    if (!clickupTaskId && novaEtapa && task.project.clickupListId) {
      const parent = novaEtapa.clickupTaskId ?? await ensureEtapaClickupTask(novaEtapa.id).catch(() => null);
      if (parent) {
        const r = await pushTaskToClickup(task.id).catch(() => null);
        if (r?.ok) { clickupTaskId = r.clickupTaskId; avisos.push("subiu pro ClickUp como subtarefa da etapa"); }
      }
    }

    if (clickupTaskId) {
      try {
        const settings = await getClickupSettings(task.project.setor.companyId);
        if (settings?.apiToken) {
          const parent = novaEtapa
            ? (novaEtapa.clickupTaskId ?? await ensureEtapaClickupTask(novaEtapa.id).catch(() => null))
            : null;
          const syncFields = input.title !== undefined || input.description !== undefined || input.dueDate !== undefined;
          if (syncFields || parent) {
            await updateClickupTask({
              apiToken:    settings.apiToken,
              taskId:      clickupTaskId,
              ...(parent ? { parent } : {}),
              name:        input.title !== undefined ? input.title.trim() : undefined,
              description: input.description !== undefined ? (input.description.trim() || "") : undefined,
              dueDate:     input.dueDate !== undefined ? (data.dueDate instanceof Date ? data.dueDate.getTime() : null) : undefined,
            });
            if (parent) avisos.push("tarefa-mãe trocada no ClickUp");
          }
          if (input.assigneeId !== undefined) avisos.push("responsável não vai pro ClickUp");
          const flowOk = flowMudou ? await setClickupStatusByName(settings.apiToken, clickupTaskId, flowDepois!.name) : false;
          if (flowOk) avisos.push(`status "${flowDepois!.name}" no ClickUp`);
          else if (flowMudou) avisos.push(`a lista do ClickUp não tem o status "${flowDepois!.name}"`);
          if (!flowOk && input.status !== undefined && novaFase !== "APROVADO" && !task.done && !flowMudou) avisos.push("status intermediário não muda no ClickUp");
          if (!flowOk && novaFase === "APROVADO" && !task.done) {
            await markClickupTaskDone(settings.apiToken, clickupTaskId, settings.statusChamadoConcluido);
            avisos.push("fechada no ClickUp");
          } else if (!flowOk && input.status !== undefined && novaFase !== "APROVADO" && task.done) {
            await reopenClickupTask(settings.apiToken, clickupTaskId);
            avisos.push("reaberta no ClickUp");
          }
        }
      } catch (e) { console.error("[assistente] clickup sync tarefa projeto:", e); }
    }

    return ok(
      `Tarefa "${input.title?.trim() ?? task.title}" atualizada: ${mudou.join(", ")}.` +
      (avisos.length ? ` (${avisos.join("; ")})` : ""),
      { data: { id: task.id, clickupTaskId }, link: taskLink(task.project.id, task.id) },
    );
  },
};

export const comentarTarefaProjeto: ToolDef<{ id: string; texto: string }> = {
  name: "comentar_tarefa_projeto",
  description:
    "Adiciona um andamento/comentário datado numa tarefa de projeto (id de listar_tarefas_projeto), sem sobrescrever a descrição. Use pra registrar aprovação lida no WhatsApp (data, quem falou e um trecho da mensagem). Se a tarefa está no ClickUp, o comentário vai pra lá também.",
  input_schema: {
    type: "object",
    properties: {
      id: { type: "string" },
      texto: { type: "string" },
    },
    required: ["id", "texto"],
  },
  mutating: true,
  run: async (input, ctx) => {
    const task = await loadTask(input.id, ctx.companyId);
    if (!task) return fail("Tarefa não encontrada. Use listar_tarefas_projeto pra pegar o id.");
    const texto = (input.texto ?? "").trim();
    if (!texto) return fail("Informe o texto do comentário.");

    let cid: string | null = null;
    if (task.clickupTaskId) {
      try {
        const settings = await getClickupSettings(task.project.setor.companyId);
        if (settings?.apiToken) {
          cid = await addCommentToClickupTask({
            apiToken: settings.apiToken, taskId: task.clickupTaskId,
            comment: ctx.channel === "MCP" ? `🤖 Claude (IA): ${texto}` : texto,
          });
        }
      } catch (e) { console.error("[assistente] clickup comentario tarefa:", e); }
    }

    // Pelo MCP quem escreve é o Claude, não o dono do token.
    const c: TaskComment = { text: texto, at: new Date().toISOString(), au: ctx.channel === "MCP" ? "Claude (IA)" : ctx.userName };
    if (cid) c.cid = cid;
    const next = [...readComments(task.comments), c];
    await prisma.projectTask.update({
      where: { id: task.id },
      data:  { comments: sanitizeComments(next) ?? Prisma.DbNull },
    });

    // A tela não grava evento de comentário; aqui grava, porque a aprovação que
    // chega pelo WhatsApp precisa aparecer na linha do tempo da tarefa.
    await prisma.projectTaskEvent.create({
      data: {
        projectId: task.project.id, taskId: task.id, type: "COMMENT",
        toText: texto.slice(0, 500), authorId: ctx.userId, authorName: ctx.userName,
      },
    }).catch(() => {});

    return ok(
      `Andamento registrado em "${task.title}"${cid ? " (também no ClickUp)" : ""}.`,
      { data: { id: task.id }, link: appUrl(`/projetos/${task.project.id}`) },
    );
  },
};

export const sincronizarProjeto: ToolDef<{ projetoId: string }> = {
  name: "sincronizar_projeto",
  description:
    "Puxa a lista do ClickUp pra dentro do projeto AGORA — o mesmo que apertar 'Atualizar' na tela do projeto. Traz tarefa nova do ClickUp pra caixa de entrada do projeto, atualiza título/prazo/conclusão das que já existem e refaz o vínculo entre tarefa principal (etapa) e subtarefas. Use ANTES de listar tarefas quando precisar do que está no ClickUp agora, e DEPOIS de mexer lá fora. Projeto sem lista do ClickUp não tem o que sincronizar e a ferramenta avisa. Use listar_projetos pra pegar o projetoId.",
  mutating: true,
  input_schema: {
    type: "object",
    properties: {
      projetoId: { type: "string", description: "Id do projeto (listar_projetos)." },
    },
    required: ["projetoId"],
  },
  run: async (input, ctx) => {
    const project = await loadProject(input.projetoId, ctx.companyId);
    if (!project) return fail(`Projeto ${input.projetoId} não encontrado nesta empresa. Use listar_projetos pra pegar o projetoId certo.`);

    const r = await syncProjectFromClickup(project.id);
    if (!r.ok) return fail(r.reason);

    // O que a skill quer saber depois de sincronizar: quanto sobrou sem etapa.
    const aOrganizar = await prisma.projectTask.count({
      where: { projectId: project.id, clickupTaskId: { not: null }, projectServiceId: null, ignoredAt: null },
    });

    const partes = [
      `${r.tasksFound} tarefa(s) na lista do ClickUp`,
      r.mirrored > 0 ? `${r.mirrored} nova(s) trazida(s) agora` : "nenhuma nova",
      `${r.atualizadas} atualizada(s)`,
    ];
    if (r.activities.completed > 0) partes.push(`${r.activities.completed} concluída(s) desde a última sync`);
    partes.push(
      aOrganizar > 0
        ? `${aOrganizar} ainda sem etapa (a organizar)`
        : "nenhuma pendente de etapa",
    );

    return ok(
      `Projeto "${r.projectName}" sincronizado: ${partes.join(" · ")}.`,
      { data: r, link: appUrl(`/projetos/${project.id}`) },
    );
  },
};

export const verDetalhamentoProjeto: ToolDef<{ projetoId: string }> = {
  name: "ver_detalhamento_projeto",
  description:
    "Lê o DETALHAMENTO do projeto — o que foi vendido ao cliente e o que deve ser feito (escopo, entregáveis, checklist '- [ ]' / '- [x]'), escrito pela equipe na Configuração do projeto. Traz também prazo, vigência e os contratos do Financeiro ligados ao projeto. Use SEMPRE antes de planejar, criar ou cobrar tarefas de um projeto, pra saber o que está no escopo e o que já foi feito. Use listar_projetos pra pegar o projetoId.",
  input_schema: {
    type: "object",
    properties: { projetoId: { type: "string", description: "Id do projeto (listar_projetos)." } },
    required: ["projetoId"],
  },
  run: async ({ projetoId }, ctx) => {
    const p = await prisma.setorClickupList.findFirst({
      where:  { id: projetoId, setor: { companyId: ctx.companyId } },
      select: {
        id: true, name: true, description: true, status: true, startDate: true, dueDate: true, deliveredAt: true,
        clientCompany: { select: { name: true } },
        contracts: { select: { label: true, status: true, isRecurring: true, billingCycle: true, service: { select: { name: true } } } },
      },
    });
    if (!p) return fail("Projeto não encontrado. Use listar_projetos pra conferir o projetoId.");

    const texto = (p.description ?? "").trim();
    const linhas = texto.split("\n");
    const total  = linhas.filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+\[( |x|X)\]/.test(l)).length;
    const feitos = linhas.filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+\[(x|X)\]/.test(l)).length;
    const contratos = p.contracts.map((c) =>
      `${c.label || c.service?.name || "contrato"} (${c.status}${c.isRecurring ? `, recorrente${c.billingCycle ? ` ${c.billingCycle}` : ""}` : ", pontual"})`,
    );

    const cab = [
      `Projeto "${p.name}" · ${p.clientCompany?.name ?? "sem cliente"} · ${p.status}`,
      `início ${fmtDate(p.startDate)} · prazo ${fmtDate(p.dueDate)}${p.deliveredAt ? ` · entregue em ${fmtDate(p.deliveredAt)}` : ""}`,
      `contratos: ${contratos.join("; ") || "nenhum ligado"}`,
    ];
    if (!texto) {
      return ok(
        `${cab.join("\n")}\n\nO projeto ainda não tem detalhamento escrito. Peça pra equipe preencher em Configurar projeto → Detalhamento (o que foi vendido e o que deve ser feito).`,
        { data: { ...p, description: null }, link: appUrl(`/projetos/${p.id}`) },
      );
    }
    return ok(
      `${cab.join("\n")}${total ? `\nchecklist: ${feitos}/${total} feitos` : ""}\n\n--- detalhamento ---\n${texto.slice(0, 8000)}${texto.length > 8000 ? "\n…(cortado)" : ""}`,
      { data: p, link: appUrl(`/projetos/${p.id}`) },
    );
  },
};


const MODELO_PADRAO = "nano-banana-pro";

export const listarModelosImagem: ToolDef<Record<string, never>> = {
  name: "listar_modelos_imagem",
  description:
    "Modelos de geração de imagem por IA disponíveis, com pra que serve cada um, quantas imagens gera por chamada e se é instantâneo ou leva alguns segundos. Também diz quais formatos existem e se o provedor está configurado. Use pra escolher o modelo certo pro tipo de peça ANTES de chamar gerar_imagem_tarefa.",
  input_schema: { type: "object", properties: {} },
  run: async () => {
    const modelos   = listImageModels();
    const provedores = await configuredProviders();
    const temStorage = storageEnabled();

    if (modelos.length === 0) return fail("Nenhum modelo de imagem disponível nesta instalação.");

    const linhas = modelos.map(
      (m) => `• ${m.id} — ${m.label}: ${m.desc} (${m.mode === "sync" ? "na hora" : "leva alguns segundos"}, até ${m.maxImages} imagem(ns) por chamada, provedor ${m.provider})`,
    );
    const avisos: string[] = [];
    if (!provedores.freepik) avisos.push("ATENÇÃO: o Freepik não tem chave configurada — nenhum modelo vai funcionar até configurar.");
    if (!temStorage) avisos.push("ATENÇÃO: o storage de arquivos não está configurado — a imagem não teria onde ser anexada, então a geração é recusada.");

    return ok(
      [
        `${modelos.length} modelo(s). Padrão quando você não escolhe: ${MODELO_PADRAO}.`,
        ...linhas,
        `Formatos: ${RATIOS.map((r) => r.label).join(" | ")}`,
        ...avisos,
      ].join("\n"),
      { data: { modelos, formatos: RATIOS, provedores, storage: temStorage, padrao: MODELO_PADRAO } },
    );
  },
};

export const gerarImagemTarefa: ToolDef<{
  tarefaId: string; prompt: string; formato?: string; modelo?: string; quantidade?: number;
}> = {
  name: "gerar_imagem_tarefa",
  description:
    "Gera uma imagem por IA e ANEXA na tarefa do projeto (e no ClickUp, quando a tarefa é espelhada). Espera a imagem ficar pronta e devolve o arquivo — é uma chamada só. O prompt vale mais que o modelo: descreva cena, estilo, cores, o que aparece escrito e o que NÃO deve aparecer. Formato default 1:1; use 4:5 pra feed e 9:16 pra story/reels. Modelo default " + MODELO_PADRAO + " (bom com texto dentro da imagem); veja listar_modelos_imagem pra escolher outro. Gasta crédito do provedor a cada chamada — não repita sem mudar o prompt.",
  mutating: true,
  input_schema: {
    type: "object",
    properties: {
      tarefaId:   { type: "string", description: "Id da tarefa de projeto (listar_tarefas_projeto)." },
      prompt:     { type: "string", description: "Descrição da imagem, 3 a 4000 caracteres. Quanto mais específico, melhor." },
      formato:    { type: "string", description: `Proporção: ${RATIOS.map((r) => r.value).join(" | ")}. Default 1:1.` },
      modelo:     { type: "string", description: `Id do modelo (listar_modelos_imagem). Default ${MODELO_PADRAO}.` },
      quantidade: { type: "number", description: "Quantas imagens gerar. Só o modelo 'classic' aceita mais de 1; os outros ignoram." },
    },
    required: ["tarefaId", "prompt"],
  },
  run: async (input, ctx) => {
    const task = await loadTask(input.tarefaId, ctx.companyId);
    if (!task) return fail(`Tarefa ${input.tarefaId} não encontrada nesta empresa. Use listar_tarefas_projeto pra pegar o id certo.`);

    const prompt = (input.prompt ?? "").trim();
    if (prompt.length < 3)    return fail("Descreva a imagem — o prompt precisa de pelo menos 3 caracteres.");
    if (prompt.length > 4000) return fail("Prompt muito longo (máximo 4000 caracteres).");

    if (input.formato && !isRatio(input.formato)) {
      return fail(`Formato "${input.formato}" não existe. Use um destes: ${RATIOS.map((r) => r.value).join(", ")}.`);
    }
    const ratio: Ratio = isRatio(input.formato) ? input.formato : "1:1";

    const r = await generateImageForTask({
      companyId:     ctx.companyId,
      projectTaskId: task.id,
      userId:        ctx.userId,
      userName:      ctx.userName,
      prompt,
      ratio,
      modelId:       input.modelo?.trim() || MODELO_PADRAO,
      numImages:     input.quantidade,
    });
    if (!r.ok) return fail(r.reason);

    const nomes = r.files.map((f) => f.fileName).join(", ");
    const links = r.files.map((f) => appUrl(`/api/storage/${f.id}`));
    return ok(
      `${r.files.length} imagem(ns) gerada(s) com ${r.model.label} (${ratio}) e anexada(s) em "${task.title}": ${nomes}.` +
        (task.clickupTaskId ? " Também vai pro ClickUp." : "") +
        `\n${links.join("\n")}`,
      {
        data: {
          tarefaId: task.id, modelo: r.model.id, modeloLabel: r.model.label, formato: ratio, prompt,
          arquivos: r.files.map((f) => ({ id: f.id, nome: f.fileName, tipo: f.mimeType, bytes: f.size, url: appUrl(`/api/storage/${f.id}`) })),
        },
        link: appUrl(`/projetos/${task.project.id}`),
      },
    );
  },
};

const STATUS_PROJETO = ["PLANEJAMENTO", "EM_ANDAMENTO", "AGUARDANDO_CLIENTE", "PAUSADO", "ENTREGUE", "CANCELADO"] as const;

/** Quantos itens de checklist o texto tem, e quantos estão marcados. */
function contaChecklist(texto: string): { total: number; feitos: number } {
  const linhas = texto.split("\n");
  return {
    total:  linhas.filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+\[( |x|X)\]/.test(l)).length,
    feitos: linhas.filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+\[(x|X)\]/.test(l)).length,
  };
}

export const atualizarProjeto: ToolDef<{
  projetoId: string; detalhamento?: string; modo?: string;
  tipo?: string; status?: string; inicio?: string | null; prazo?: string | null;
}> = {
  name: "atualizar_projeto",
  description:
    "ESCREVE o detalhamento do projeto (o que foi vendido e o que deve ser feito) e ajusta tipo, início e prazo. O detalhamento aceita markdown leve: **negrito**, títulos com #, listas com '- ' e checklist com '- [ ] item' / '- [x] item' — é o mesmo texto que a equipe vê no botão Detalhamento e onde marca os itens. Leia com ver_detalhamento_projeto ANTES: quando o projeto já tem texto, é obrigatório dizer o modo (substituir = troca tudo; acrescentar = adiciona no fim), pra não apagar escopo escrito pela equipe. Muda também o status; pôr ENTREGUE marca a data de entrega e dá os pontos da entrega pro time, e projeto que entrega contrato tem o status reconciliado com o Financeiro (a resposta avisa se ele foi corrigido).",
  mutating: true,
  input_schema: {
    type: "object",
    properties: {
      projetoId:    { type: "string", description: "Id do projeto (listar_projetos)." },
      detalhamento: { type: "string", description: "Texto em markdown. Vazio ('') apaga o detalhamento (exige modo=substituir)." },
      modo:         { type: "string", description: "'substituir' troca o texto todo; 'acrescentar' adiciona no fim. Obrigatório quando já existe texto." },
      tipo:         { type: "string", description: `Segmento: ${DEFAULT_SEGMENTS.map((x) => x.value).join(" | ")} ou um segmento novo com o nome que a equipe usa (ex.: Branding). '' tira o segmento.` },
      status:       { type: "string", description: `Andamento: ${STATUS_PROJETO.join(" | ")}. ENTREGUE registra a entrega e pontua o time (uma vez só).` },
      inicio:       { type: "string", description: "Data de início (ISO 8601 com fuso). null remove." },
      prazo:        { type: "string", description: "Prazo final (ISO 8601 com fuso). null remove." },
    },
    required: ["projetoId"],
  },
  run: async (input, ctx) => {
    const p = await prisma.setorClickupList.findFirst({
      where:  { id: input.projetoId, setor: { companyId: ctx.companyId } },
      select: {
        id: true, name: true, description: true, status: true, dueDate: true,
        setor: { select: { companyId: true } },
      },
    });
    if (!p) return fail(`Projeto ${input.projetoId} não encontrado nesta empresa. Use listar_projetos pra pegar o projetoId certo.`);

    const data: Prisma.SetorClickupListUpdateInput = {};
    const feito: string[] = [];

    if (input.detalhamento !== undefined) {
      const novo  = input.detalhamento.trim();
      const atual = (p.description ?? "").trim();
      const modo  = (input.modo ?? "").trim().toLowerCase();

      if (atual && !modo) {
        const { total, feitos } = contaChecklist(atual);
        return fail(
          `O projeto "${p.name}" já tem detalhamento escrito (${atual.length} caracteres` +
          `${total ? `, checklist ${feitos}/${total}` : ""}). Leia com ver_detalhamento_projeto e chame de novo com ` +
          `modo="acrescentar" (adiciona no fim) ou modo="substituir" (troca tudo, apagando o que a equipe escreveu).`,
        );
      }
      if (modo && modo !== "substituir" && modo !== "acrescentar") {
        return fail(`modo "${input.modo}" não existe. Use "substituir" ou "acrescentar".`);
      }
      if (modo === "acrescentar") {
        if (!novo) return fail("Nada pra acrescentar — o detalhamento veio vazio.");
        data.description = atual ? `${atual}\n\n${novo}` : novo;
        feito.push("detalhamento acrescentado");
      } else {
        data.description = novo || null;
        feito.push(novo ? "detalhamento reescrito" : "detalhamento apagado");
      }
    }

    if (input.tipo !== undefined) {
      const t = normalizeSegment(input.tipo ?? "");
      data.type = t;
      feito.push(t ? `segmento ${segmentLabel(t)}` : "segmento removido");
    }

    // Entrega: marca a data e pontua UMA vez (addScoreOnce por projeto). O
    // "no prazo" é julgado pelo prazo que o projeto JÁ tinha, não por um que
    // venha nesta mesma chamada — senão bastaria mover o prazo pra hoje pra
    // nunca atrasar. Mesma regra do PATCH da tela.
    let statusPedido: (typeof STATUS_PROJETO)[number] | null = null;
    let virouEntregue = false;
    if (input.status !== undefined) {
      const st = (input.status ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
      if (!STATUS_PROJETO.includes(st as (typeof STATUS_PROJETO)[number])) {
        return fail(`Status "${input.status}" não existe. Use: ${STATUS_PROJETO.join(", ")}.`);
      }
      statusPedido  = st as (typeof STATUS_PROJETO)[number];
      virouEntregue = statusPedido === "ENTREGUE" && p.status !== "ENTREGUE";
      data.status   = statusPedido;
      if (virouEntregue) data.deliveredAt = new Date();
      feito.push(`status ${statusPedido}`);
    }

    for (const [campo, valor, rotulo] of [
      ["startDate", input.inicio, "início"],
      ["dueDate",   input.prazo,  "prazo"],
    ] as const) {
      if (valor === undefined) continue;
      if (valor === null) {
        (data as Record<string, unknown>)[campo] = null;
        feito.push(`${rotulo} removido`);
        continue;
      }
      const d = parseDate(valor);
      if (!d) return fail(`Não entendi a data de ${rotulo} ("${valor}"). Use ISO 8601 com fuso, ex.: 2026-11-30T18:00:00-03:00.`);
      (data as Record<string, unknown>)[campo] = d;
      feito.push(`${rotulo} ${fmtDate(d)}`);
    }

    if (feito.length === 0) return fail("Nada pra atualizar — informe detalhamento, tipo, status, inicio ou prazo.");

    const atualizado = await prisma.setorClickupList.update({
      where:  { id: p.id },
      data,
      select: { id: true, name: true, description: true, type: true, status: true, startDate: true, dueDate: true, deliveredAt: true },
    });

    if (virouEntregue) {
      await awardProjectDelivery({
        projectId:   p.id,
        companyId:   p.setor.companyId,
        dueDate:     p.dueDate,
        deliveredAt: atualizado.deliveredAt ?? new Date(),
        fallbackUserId: ctx.userId,
      }).catch(() => {});
    }

    // Projeto que entrega contrato tem a vigência mandando no status: dizer
    // "entregue" com a gestão ainda ativa no Financeiro é corrigido aqui. Se
    // isso acontecer, quem chamou precisa saber — senão acha que gravou.
    let corrigido: string | null = null;
    if (statusPedido) {
      await syncProjectStatus(p.id).catch(() => {});
      const depois = await prisma.setorClickupList.findUnique({
        where: { id: p.id }, select: { status: true },
      });
      if (depois && depois.status !== statusPedido) corrigido = depois.status;
    }

    const { total, feitos } = contaChecklist(atualizado.description ?? "");
    return ok(
      `Projeto "${atualizado.name}": ${feito.join(" · ")}.` +
        (total ? ` Checklist agora: ${feitos}/${total} feitos.` : "") +
        (virouEntregue ? " Entrega registrada e pontuada pro time." : "") +
        (corrigido ? ` ATENÇÃO: o status voltou pra ${corrigido} — os contratos do cliente no Financeiro mandam na vigência deste projeto.` : ""),
      { data: { ...atualizado, ...(corrigido ? { status: corrigido } : {}) }, link: appUrl(`/projetos/${atualizado.id}`) },
    );
  },
};

export const concluirEtapaProjeto: ToolDef<{ etapaId: string; concluir?: boolean; forcar?: boolean }> = {
  name: "concluir_etapa_projeto",
  description:
    "Conclui (ou reabre, com concluir=false) uma etapa de projeto (id de listar_etapas_projeto). Etapa concluída sai da lista ativa do projeto e vai pra aba Concluído — use quando o mês/fase fechou e todas as tarefas estão prontas. Se ainda houver tarefa aberta, avisa e NÃO conclui (a menos que forcar=true). Só no GoHub: não fecha nada no ClickUp. Tarefa nova ou reaberta na etapa reabre a etapa sozinha.",
  input_schema: {
    type: "object",
    properties: {
      etapaId: { type: "string" },
      concluir: { type: "boolean", description: "true (default) conclui; false reabre" },
      forcar: { type: "boolean", description: "Conclui mesmo com tarefa aberta" },
    },
    required: ["etapaId"],
  },
  mutating: true,
  run: async (input, ctx) => {
    const etapa = await prisma.projectService.findFirst({
      where:  { id: input.etapaId, project: { setor: { companyId: ctx.companyId } } },
      select: { id: true, name: true, completedAt: true, projectId: true, service: { select: { name: true } } },
    });
    if (!etapa) return fail("Etapa não encontrada. Use listar_etapas_projeto pra pegar o etapaId.");
    const label = etapaLabel(etapa);
    const concluir = input.concluir !== false;
    if (!concluir) {
      if (!etapa.completedAt) return ok(`A etapa "${label}" já está aberta.`, { data: { id: etapa.id } });
      await reopenEtapaIfCompleted(etapa.id);
      return ok(`Etapa "${label}" reaberta.`, { data: { id: etapa.id }, link: appUrl(`/projetos/${etapa.projectId}`) });
    }
    if (etapa.completedAt) return ok(`A etapa "${label}" já estava concluída.`, { data: { id: etapa.id } });
    const abertas = await prisma.projectTask.count({ where: { projectServiceId: etapa.id, done: false, ignoredAt: null } });
    if (abertas > 0 && !input.forcar) {
      return fail(`A etapa "${label}" ainda tem ${abertas} tarefa(s) aberta(s). Conclua as tarefas antes ou chame de novo com forcar=true.`);
    }
    await prisma.projectService.update({ where: { id: etapa.id }, data: { completedAt: new Date() } });
    return ok(`Etapa "${label}" concluída${abertas ? ` (com ${abertas} tarefa(s) ainda aberta(s))` : ""}.`, { data: { id: etapa.id }, link: appUrl(`/projetos/${etapa.projectId}`) });
  },
};

// Checklist da tarefa: sub-passos leves (só GoHub — não vai pro ClickUp).
// Item é apontado pelo número (1, 2…) ou por um trecho do texto.
function achaItem(lista: ChecklistItem[], ref: string | number): number {
  const n = typeof ref === "number" ? ref : /^\d+$/.test(String(ref).trim()) ? Number(String(ref).trim()) : NaN;
  if (Number.isInteger(n) && n >= 1 && n <= lista.length) return n - 1;
  const alvo = String(ref).trim().toLowerCase();
  if (!alvo) return -1;
  const exato = lista.findIndex((c) => c.text.toLowerCase() === alvo);
  return exato >= 0 ? exato : lista.findIndex((c) => c.text.toLowerCase().includes(alvo));
}

export const checklistTarefaProjeto: ToolDef<{
  id: string; adicionar?: string[]; marcar?: (string | number)[]; desmarcar?: (string | number)[];
  remover?: (string | number)[]; substituir?: string[];
}> = {
  name: "checklist_tarefa_projeto",
  description:
    "Mexe no CHECKLIST de uma tarefa de projeto (id de listar_tarefas_projeto) — os pequenos passos dentro da tarefa (ex.: 'Coletar fotos', 'Montar layout', 'Revisar texto'). adicionar: itens novos no fim. marcar / desmarcar / remover: itens pelo número (1, 2…, como vem em listar_tarefas_projeto) ou por um trecho do texto. substituir: troca a lista inteira ([] limpa). Sem nenhum campo além do id, só mostra o checklist. Até 50 itens de 200 caracteres. Só no GoHub (não vai pro ClickUp) e não muda o status da tarefa.",
  input_schema: {
    type: "object",
    properties: {
      id: { type: "string", description: "Id da tarefa" },
      adicionar: { type: "array", items: { type: "string" }, description: "Itens novos (vão pro fim)" },
      marcar: { type: "array", items: { type: ["string", "number"] }, description: "Itens a marcar como feitos (número ou trecho)" },
      desmarcar: { type: "array", items: { type: ["string", "number"] }, description: "Itens a desmarcar" },
      remover: { type: "array", items: { type: ["string", "number"] }, description: "Itens a apagar" },
      substituir: { type: "array", items: { type: "string" }, description: "Troca a lista inteira (todos desmarcados). [] limpa." },
    },
    required: ["id"],
  },
  mutating: true,
  run: async (input, ctx) => {
    const task = await loadTask(input.id, ctx.companyId);
    if (!task) return fail("Tarefa não encontrada. Use listar_tarefas_projeto pra pegar o id.");
    const row = await prisma.projectTask.findUnique({ where: { id: task.id }, select: { checklist: true } });
    // Cliente MCP às vezes manda array como texto JSON.
    const arr = <T,>(v: unknown): T[] | undefined => {
      if (v === undefined) return undefined;
      if (typeof v === "string" && v.trim().startsWith("[")) { try { v = JSON.parse(v); } catch { /* segue */ } }
      return Array.isArray(v) ? (v as T[]) : typeof v === "string" || typeof v === "number" ? [v as T] : [];
    };
    const adicionar = arr<string>(input.adicionar);
    const marcar = arr<string | number>(input.marcar);
    const desmarcar = arr<string | number>(input.desmarcar);
    const remover = arr<string | number>(input.remover);
    const substituir = arr<string>(input.substituir);

    let lista: ChecklistItem[] = substituir !== undefined
      ? substituir.map((t) => ({ text: String(t), done: false, doneAt: null }))
      : readChecklist(row?.checklist);
    const naoAchou: string[] = [];
    const agora = new Date().toISOString();
    // Marca/desmarca ANTES de remover, pra numeração bater com a que a pessoa viu.
    for (const ref of marcar ?? []) {
      const i = achaItem(lista, ref);
      if (i < 0) naoAchou.push(String(ref)); else if (!lista[i].done) lista[i] = { ...lista[i], done: true, doneAt: agora };
    }
    for (const ref of desmarcar ?? []) {
      const i = achaItem(lista, ref);
      if (i < 0) naoAchou.push(String(ref)); else lista[i] = { ...lista[i], done: false, doneAt: null };
    }
    if (remover?.length) {
      const fora = new Set<number>();
      for (const ref of remover) { const i = achaItem(lista, ref); if (i < 0) naoAchou.push(String(ref)); else fora.add(i); }
      lista = lista.filter((_, i) => !fora.has(i));
    }
    for (const t of adicionar ?? []) lista.push({ text: String(t), done: false, doneAt: null });

    const mexeu = [adicionar, marcar, desmarcar, remover, substituir].some((x) => x !== undefined);
    const limpo = sanitizeChecklist(lista);
    if (mexeu) {
      await prisma.projectTask.update({ where: { id: task.id }, data: { checklist: limpo ?? Prisma.DbNull } });
    }
    const final = limpo ?? [];
    const feitos = final.filter((c) => c.done).length;
    const linhas = final.map((c, i) => `${i + 1}. [${c.done ? "x" : " "}] ${c.text}`);
    return ok(
      `${mexeu ? "Checklist atualizado" : "Checklist"} de "${task.title}" — ${feitos}/${final.length} feitos` +
      (linhas.length ? `:\n${linhas.join("\n")}` : " (vazio)") +
      (naoAchou.length ? `\n⚠️ Não achei: ${naoAchou.join(", ")}` : ""),
      {
        data: { id: task.id, feitos, total: final.length, itens: final.map((c, i) => ({ n: i + 1, item: c.text, feito: c.done })), naoAchou },
        link: taskLink(task.project.id, task.id),
      },
    );
  },
};

export const projetosTools: ToolDef[] = [
  verDetalhamentoProjeto,
  atualizarProjeto,
  listarEtapasProjeto,
  criarEtapaProjeto,
  concluirEtapaProjeto,
  listarTarefasProjeto,
  listarComentariosTarefaProjeto,
  atualizarTarefaProjeto,
  checklistTarefaProjeto,
  comentarTarefaProjeto,
  sincronizarProjeto,
  listarModelosImagem,
  gerarImagemTarefa,
];
