// Tempo médio ESTIMADO por tipo de trabalho — não é apontamento de horas.
// Serve pro relatório do cliente mostrar "≈ 18h de trabalho" com base na média
// de cada tipo de entrega. Ordem numa tarefa:
//   1. estimatedMinutes da própria tarefa (ajuste manual)
//   2. o maior tempo entre as etiquetas dela (Reels, Carrossel…)
//   3. o tempo padrão do serviço da etapa
// Chamado resolvido usa um tempo único (kind CHAMADO, key "*").

import { prisma } from "@/lib/prisma";

export type WorkEstimates = {
  tag: Map<string, number>;     // etiqueta em minúsculas → minutos
  service: Map<string, number>; // serviceId → minutos
  chamado: number | null;
};

export async function loadWorkEstimates(agencyId: string | null | undefined): Promise<WorkEstimates> {
  const out: WorkEstimates = { tag: new Map(), service: new Map(), chamado: null };
  if (!agencyId) return out;
  const rows = await prisma.workTimeEstimate.findMany({ where: { companyId: agencyId } });
  for (const r of rows) {
    if (r.minutes <= 0) continue;
    if (r.kind === "TAG") out.tag.set(r.key, r.minutes);
    else if (r.kind === "SERVICE") out.service.set(r.key, r.minutes);
    else if (r.kind === "CHAMADO") out.chamado = r.minutes;
  }
  return out;
}

export function estimateTaskMinutes(
  t: { estimatedMinutes: number | null; tags: string[]; serviceId: string | null },
  est: WorkEstimates,
): number | null {
  if (t.estimatedMinutes && t.estimatedMinutes > 0) return t.estimatedMinutes;
  const porTag = t.tags.map((x) => est.tag.get(x.trim().toLowerCase()) ?? 0);
  const maxTag = porTag.length ? Math.max(...porTag) : 0;
  if (maxTag > 0) return maxTag;
  if (t.serviceId) return est.service.get(t.serviceId) ?? null;
  return null;
}

export { formatMinutos, parseMinutos } from "@/lib/work-time-format";
