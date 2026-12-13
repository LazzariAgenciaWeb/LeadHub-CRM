/**
 * Divisão de um boleto entre serviços.
 *
 * Vários clientes pagam 2 a 5 serviços (consultoria, assinatura, gestão, site…)
 * num boleto só. A cobrança continua UMA — igual ao Bling — e a divisão fica
 * dentro dela, em ClientInvoiceItem. Os serviços que saem juntos têm o mesmo
 * `ClientService.billingGroup`; sem grupo, o serviço tem boleto próprio.
 *
 * Regras:
 *   - A soma tem que bater no centavo. Não bateu, não divide: quem chama manda
 *     pra revisão. Nunca se adivinha a divisão.
 *   - Os itens ficam congelados na cobrança (rótulo e valor). Reajustar o
 *     serviço depois não muda os meses que já foram cobrados.
 *   - Cobrança com itens tem clientServiceId nulo; com um serviço só, vale o
 *     clientServiceId e não há itens. Use invoiceParts() pra ler os dois casos.
 *   - O recebido de cada parte é calculado, não gravado: baixa, parcial e
 *     estorno mexem só na cobrança (invoice-ops.ts) e a divisão acompanha.
 *
 * Sem acesso ao banco de propósito — dá pra testar com dados soltos.
 */

import { dueInMonth } from "@/app/(admin)/financeiro/lib";

export interface SplitService {
  id: string;
  clientCompanyId: string;
  label: string;
  amountCents: number | null;
  status: string;
  isRecurring: boolean;
  billingCycle: string | null;
  renewsAt: Date | null;
  startedAt: Date | null;
  endedAt: Date | null;
  billingGroup: string | null;
  service?: { name: string } | null;
}

export interface SplitItem {
  clientServiceId: string | null;
  label: string;
  serviceName: string | null;
  amountCents: number;
}

/** O que um boleto cobra: um serviço sozinho ou um grupo de serviços. */
export interface BillingUnit {
  /** Nome do grupo, ou null quando é um serviço com boleto próprio. */
  group: string | null;
  serviceIds: string[];
  amountCents: number;
  items: SplitItem[];
}

/** Campos do serviço que a divisão precisa ler — um lugar só pra não faltar nenhum. */
export const SPLIT_SERVICE_SELECT = {
  id: true, clientCompanyId: true, label: true, amountCents: true, status: true, isRecurring: true,
  billingCycle: true, renewsAt: true, startedAt: true, endedAt: true, billingGroup: true,
  service: { select: { name: true } },
} as const;

/** Nome do grupo como digitado, sem espaço sobrando. Vazio → null (boleto próprio). */
export function cleanBillingGroup(raw: unknown): string | null {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || null;
}

/** Chave de comparação: "Boleto Único" e "boleto único" são o mesmo grupo. */
export const billingGroupKey = (g: string | null | undefined) => (cleanBillingGroup(g) ?? "").toLocaleLowerCase("pt-BR");

const toItem = (s: SplitService): SplitItem => ({
  clientServiceId: s.id,
  label: s.label,
  serviceName: s.service?.name ?? null,
  amountCents: s.amountCents ?? 0,
});

/**
 * Boletos que UM cliente deve ter na competência. No grupo só entram os
 * serviços devidos naquele mês (vigência e ciclo); o serviço sem grupo entra
 * sempre que estiver ativo, pra cobrança adiantada ou atrasada ainda achar o
 * contrato pelo valor.
 */
export function billingUnits(services: SplitService[], month: string): BillingUnit[] {
  const units: BillingUnit[] = [];
  const groups = new Map<string, SplitService[]>();
  for (const s of services) {
    if (!s.isRecurring || s.status !== "ATIVO" || !s.amountCents) continue;
    const key = billingGroupKey(s.billingGroup);
    if (!key) {
      units.push({ group: null, serviceIds: [s.id], amountCents: s.amountCents, items: [toItem(s)] });
    } else if (dueInMonth(s, month)) {
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
  }
  for (const members of groups.values()) {
    units.push({
      group: cleanBillingGroup(members[0].billingGroup),
      serviceIds: members.map((s) => s.id),
      amountCents: members.reduce((n, s) => n + (s.amountCents ?? 0), 0),
      items: members.map(toItem),
    });
  }
  return units;
}

/**
 * Qual boleto do cliente tem exatamente este valor? `covered` são os serviços
 * que já têm cobrança no mês — não se cobra o mesmo serviço duas vezes.
 * Nenhum ou mais de um com o valor = null (não dá pra saber).
 */
export function matchUnit(units: BillingUnit[], amountCents: number, covered: Set<string>): BillingUnit | null {
  const hits = units.filter((u) => u.amountCents === amountCents && !u.serviceIds.some((id) => covered.has(id)));
  return hits.length === 1 ? hits[0] : null;
}

/** Como gravar a unidade na cobrança: serviço direto ou itens. */
export function unitToInvoiceData(u: BillingUnit): { clientServiceId: string | null; items: SplitItem[] } {
  return u.serviceIds.length === 1 ? { clientServiceId: u.serviceIds[0], items: [] } : { clientServiceId: null, items: u.items };
}

/**
 * Reparte `total` centavos na proporção dos pesos, sem sobrar nem faltar
 * centavo (o resto vai pras maiores frações).
 */
export function allocateCents(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const out = weights.map((w) => Math.floor((total * w) / sum));
  const rest = total - out.reduce((a, b) => a + b, 0);
  weights
    .map((w, i) => ({ i, frac: (total * w) % sum }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
    .slice(0, rest)
    .forEach(({ i }) => out[i]++);
  return out;
}

export interface InvoicePart extends SplitItem {
  /** Quanto do recebido cabe a este serviço. */
  receivedCents: number;
}

/**
 * A cobrança aberta por serviço, com o recebido repartido na mesma proporção.
 * Recebido acima do valor (juros, multa) não pertence a serviço nenhum e volta
 * separado em `extraCents`. Cobrança sem serviço vem como uma parte só, com
 * clientServiceId nulo — nunca some do total.
 */
export function invoiceParts(inv: {
  description: string;
  amountCents: number;
  status: string;
  paidCents: number | null;
  clientServiceId: string | null;
  clientService?: { label: string; service?: { name: string } | null } | null;
  items?: { clientServiceId: string | null; label: string; serviceName: string | null; amountCents: number }[];
}): { parts: InvoicePart[]; extraCents: number } {
  const received = inv.paidCents ?? (inv.status === "PAGO" ? inv.amountCents : 0);
  const within = Math.min(received, inv.amountCents);
  const items: SplitItem[] = inv.items?.length
    ? inv.items
    : [{
        clientServiceId: inv.clientServiceId,
        label: inv.clientService?.label ?? inv.description,
        serviceName: inv.clientService?.service?.name ?? null,
        amountCents: inv.amountCents,
      }];
  const rec = allocateCents(within, items.map((i) => i.amountCents));
  return {
    parts: items.map((i, n) => ({
      clientServiceId: i.clientServiceId, label: i.label, serviceName: i.serviceName, amountCents: i.amountCents,
      receivedCents: rec[n],
    })),
    extraCents: received - within,
  };
}

/** Serviços que já têm cobrança, contando os que estão dentro de boleto dividido. */
export function billedServiceIds(
  invoices: { clientServiceId: string | null; items?: { clientServiceId: string | null }[] }[],
): Set<string> {
  const out = new Set<string>();
  for (const i of invoices) {
    if (i.clientServiceId) out.add(i.clientServiceId);
    for (const it of i.items ?? []) if (it.clientServiceId) out.add(it.clientServiceId);
  }
  return out;
}
