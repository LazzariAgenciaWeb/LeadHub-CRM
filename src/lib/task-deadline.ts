import { prisma } from "./prisma";
import { getClickupSettings, updateClickupTask } from "./clickup";
import { addBusinessDaysBR, DEFAULT_ADJUST_DAYS } from "./task-deadline-shared";

/**
 * Prazo da tarefa quando o cliente pede ajuste: cada arte/texto alterado soma
 * N dias úteis (padrão 2, por serviço) a partir do prazo atual — ou de hoje,
 * se o prazo já passou. O prazo de antes fica em originalDueDate (só a 1ª vez)
 * e a linha do tempo registra o motivo. A equipe pode mudar à mão depois.
 */

export { DEFAULT_ADJUST_DAYS };

/** Dias úteis por peça do serviço da etapa (null no serviço = padrão). */
export async function adjustDaysFor(projectServiceId: string | null): Promise<number> {
  if (!projectServiceId) return DEFAULT_ADJUST_DAYS;
  const step = await prisma.projectService.findUnique({
    where:  { id: projectServiceId },
    select: { service: { select: { adjustDaysPerPiece: true } } },
  });
  const v = step?.service?.adjustDaysPerPiece;
  return typeof v === "number" && v >= 0 ? v : DEFAULT_ADJUST_DAYS;
}

/** Quantas peças diferentes têm ajuste (ajuste "na peça toda" conta como 1). */
export function countAdjustedItems(list: { fileId: string | null }[]): number {
  return new Set(list.map((a) => a.fileId ?? "__peca__")).size;
}

/**
 * Empurra o prazo por `items` peças alteradas. Sem prazo, ou serviço com 0
 * dias, não mexe. Best-effort: nunca lança.
 */
export async function extendDueForAdjustments(taskId: string, items: number): Promise<{ from: Date; to: Date } | null> {
  if (items <= 0) return null;
  try {
    const task = await prisma.projectTask.findUnique({
      where:  { id: taskId },
      select: {
        id: true, projectId: true, dueDate: true, originalDueDate: true, clickupTaskId: true, projectServiceId: true,
        project: { select: { setor: { select: { companyId: true } } } },
      },
    });
    if (!task?.dueDate) return null;
    const perPiece = await adjustDaysFor(task.projectServiceId);
    const days = perPiece * items;
    if (days <= 0) return null;

    const now = new Date();
    const base = task.dueDate > now ? task.dueDate : now;
    const to = addBusinessDaysBR(base, days);

    await prisma.projectTask.update({
      where: { id: task.id },
      data:  { dueDate: to, originalDueDate: task.originalDueDate ?? task.dueDate },
    });
    await prisma.projectTaskEvent.create({
      data: {
        taskId: task.id, projectId: task.projectId, type: "DUE_ADJUST", authorName: "Automático",
        fromText: task.dueDate.toISOString(),
        // novo prazo | peças | dias úteis por peça
        toText: `${to.toISOString()}|${items}|${perPiece}`,
      },
    }).catch(() => {});

    // ClickUp com o mesmo prazo — senão a próxima sincronização traz o antigo de volta.
    if (task.clickupTaskId) {
      const settings = await getClickupSettings(task.project.setor.companyId).catch(() => null);
      if (settings?.apiToken) {
        await updateClickupTask({ apiToken: settings.apiToken, taskId: task.clickupTaskId, dueDate: to.getTime() }).catch(() => false);
      }
    }
    return { from: task.dueDate, to };
  } catch (e) {
    console.error("[prazo] não recalculou:", e);
    return null;
  }
}
