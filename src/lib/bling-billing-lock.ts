/**
 * Quem é cobrado pelo Bling não é faturado no GoHub.
 *
 * Com o sync automático ligado, a cobrança nasce no Bling e chega aqui pronta
 * (boleto, divisão por serviço, baixa). Lançar a mesma no GoHub duplicaria.
 * Vale pro cliente vinculado a um contato do Bling e pra vencimento a partir
 * da data de corte — antes dela o sync não traz nada, e o GoHub fatura normal.
 */

import { prisma } from "./prisma";

/** Cliente → data de corte, só pra quem já é cobrado pelo Bling. */
export async function blingBilledClients(clientIds: string[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (clientIds.length === 0) return out;
  const integrations = await prisma.blingIntegration.findMany({
    where: { autoSync: true, financeCutoff: { not: null }, status: { not: "DISCONNECTED" } },
    select: { companyId: true, financeCutoff: true },
  });
  if (integrations.length === 0) return out;
  const cutoffOf = new Map(integrations.map((i) => [i.companyId, i.financeCutoff!]));
  const linked = await prisma.company.findMany({
    where: { id: { in: clientIds }, blingContactId: { not: null }, parentCompanyId: { in: [...cutoffOf.keys()] } },
    select: { id: true, parentCompanyId: true },
  });
  for (const c of linked) out.set(c.id, cutoffOf.get(c.parentCompanyId!)!);
  return out;
}

/** A cobrança com este vencimento vem do Bling? */
export function comesFromBling(locks: Map<string, Date>, clientId: string, dueDate: Date): boolean {
  const cutoff = locks.get(clientId);
  return !!cutoff && dueDate >= cutoff;
}
