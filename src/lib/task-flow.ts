import { prisma } from "@/lib/prisma";
import { DEFAULT_FLOW, readFlow, foldStatusName, flowEventTarget, effectiveFlowStatus, type Flow, type FlowEvent, type FlowStatus, type Phase } from "@/lib/task-flow-shared";
import { updateClickupTask, getClickupSettings } from "@/lib/clickup";

/**
 * Fluxo de status (servidor). Vale o da ETAPA quando ela escolheu um; senão o
 * do serviço da etapa; senão o padrão (DEFAULT_FLOW: … Aprovado → Concluído).
 */

export const FLOW_SELECT = {
  id: true, name: true, statuses: true, onSendId: true, onApproveId: true, onAdjustId: true,
} as const;

const STEP_FLOW_SELECT = {
  taskFlow: { select: FLOW_SELECT },
  service:  { select: { taskFlow: { select: FLOW_SELECT } } },
} as const;

// Cache curto: o sync do ClickUp passa por dezenas de tarefas da mesma etapa.
const cache = new Map<string, { at: number; flow: Flow }>();
const TTL = 30_000;

export async function flowForStep(stepId: string | null | undefined, opts: { cached?: boolean } = {}): Promise<Flow> {
  if (!stepId) return DEFAULT_FLOW;
  if (opts.cached) {
    const hit = cache.get(stepId);
    if (hit && Date.now() - hit.at < TTL) return hit.flow;
  }
  const s = await prisma.projectService.findUnique({ where: { id: stepId }, select: STEP_FLOW_SELECT });
  const row = s?.taskFlow ?? s?.service?.taskFlow ?? null;
  const flow = row ? readFlow(row) : DEFAULT_FLOW;
  cache.set(stepId, { at: Date.now(), flow });
  return flow;
}

export async function flowForTask(taskId: string): Promise<Flow> {
  const t = await prisma.projectTask.findUnique({ where: { id: taskId }, select: { projectServiceId: true } });
  return flowForStep(t?.projectServiceId ?? null);
}

/** Fluxo de cada etapa (lista de tarefas, MCP). Etapa sem fluxo leva o padrão. */
export async function flowsForSteps(stepIds: string[]): Promise<Map<string, Flow>> {
  const out = new Map<string, Flow>();
  const ids = [...new Set(stepIds.filter(Boolean))];
  if (!ids.length) return out;
  const steps = await prisma.projectService.findMany({ where: { id: { in: ids } }, select: { id: true, ...STEP_FLOW_SELECT } });
  for (const s of steps) {
    const row = s.taskFlow ?? s.service?.taskFlow ?? null;
    out.set(s.id, row ? readFlow(row) : DEFAULT_FLOW);
  }
  return out;
}

/**
 * Põe a tarefa do ClickUp no status de mesmo nome (sem ligar pra maiúscula ou
 * acento). Tenta o nome direto; se a lista não tiver, procura entre os status
 * da lista. Best-effort: false = não achou/falhou (quem chama cai no
 * concluir/reabrir de sempre).
 */
export async function setClickupStatusByName(apiToken: string, taskId: string, name: string): Promise<boolean> {
  try {
    const taskRes = await fetch(`https://api.clickup.com/api/v2/task/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: apiToken }, cache: "no-store",
    });
    if (!taskRes.ok) return false;
    const task = await taskRes.json();
    const atual = task?.status?.status as string | undefined;
    if (atual && foldStatusName(atual) === foldStatusName(name)) return true;
    const listId = task?.list?.id as string | undefined;
    if (!listId) return false;
    const listRes = await fetch(`https://api.clickup.com/api/v2/list/${listId}`, { headers: { Authorization: apiToken }, cache: "no-store" });
    if (!listRes.ok) return false;
    const list = await listRes.json();
    const statuses: { status: string }[] = list?.statuses ?? [];
    const match = statuses.find((s) => foldStatusName(s.status) === foldStatusName(name));
    if (!match) return false;
    return await updateClickupTask({ apiToken, taskId, status: match.status });
  } catch {
    return false;
  }
}

/** Status (nome/tipo) de uma lista do ClickUp — pra montar um fluxo igual. */
export async function fetchClickupListStatuses(apiToken: string, listId: string): Promise<{ status: string; type: string }[] | null> {
  try {
    const res = await fetch(`https://api.clickup.com/api/v2/list/${encodeURIComponent(listId)}`, {
      headers: { Authorization: apiToken }, cache: "no-store",
    });
    if (!res.ok) return null;
    const list = await res.json();
    const statuses: { status: string; type: string; orderindex?: number }[] = list?.statuses ?? [];
    return statuses
      .slice()
      .sort((a, b) => (a.orderindex ?? 0) - (b.orderindex ?? 0))
      .map((s) => ({ status: String(s.status), type: String(s.type) }));
  } catch {
    return null;
  }
}

/**
 * Movimento automático (enviar pra aprovação, cliente aprovou, pediu ajuste)
 * numa tarefa com fluxo: pra qual status ela vai e o que gravar. Sem fluxo,
 * `target` é null e a fase é a padrão do movimento.
 */
export async function flowMove(
  task: { projectServiceId: string | null; flowStatus: string | null; status: string },
  ev: FlowEvent,
): Promise<{ target: FlowStatus | null; before: FlowStatus | null; phase: Phase }> {
  const flow = await flowForStep(task.projectServiceId);
  const target = flowEventTarget(flow, ev);
  const before = effectiveFlowStatus(flow, task.flowStatus, task.status);
  const phase: Phase = target?.phase ?? (ev === "send" ? "AGUARDANDO_CLIENTE" : ev === "approve" ? "APROVADO" : "EM_PRODUCAO");
  return { target, before, phase };
}

/** Evento do feed pra troca de status do fluxo (nome legível + cor). */
export function flowEventRow(
  base: { taskId: string; projectId: string; authorId?: string | null; authorName?: string | null; byClient?: boolean },
  before: FlowStatus | null,
  after: FlowStatus | null,
) {
  if (!after || after.id === before?.id) return [];
  return [{ ...base, type: "FLOW_STATUS", fromText: before?.name ?? null, toText: `${after.name}|${after.color}` }];
}

/** Reflete o status do fluxo no ClickUp (mesmo nome). Best-effort, nunca lança. */
export async function pushFlowStatusToClickup(companyId: string, clickupTaskId: string | null, name: string | null | undefined): Promise<boolean> {
  if (!clickupTaskId || !name) return false;
  try {
    const settings = await getClickupSettings(companyId);
    if (!settings?.apiToken) return false;
    return await setClickupStatusByName(settings.apiToken, clickupTaskId, name);
  } catch {
    return false;
  }
}
