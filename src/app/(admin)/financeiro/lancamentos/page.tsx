import { redirect } from "next/navigation";
import { getEffectiveSession } from "@/lib/effective-session";
import { isClientPortalUser } from "@/lib/client-portal";
import { prisma } from "@/lib/prisma";
import { can } from "@/lib/permissions";
import { billedServiceIds, cleanBillingGroup } from "@/lib/invoice-split";
import { blingBilledClients, comesFromBling } from "@/lib/bling-billing-lock";
import LancamentosPanel, { type LancamentosData } from "./LancamentosPanel";
import { dueInMonth, monthKey, monthRange, nomeCliente, shiftMonth, venceu } from "../lib";

export const dynamic = "force-dynamic";

/**
 * Lançamentos do mês — a tela OPERACIONAL do fechamento: a fila "a faturar"
 * com seleção/ignorar e as vendas fechadas na competência. A Visão geral
 * ficou com o retrato (números, meta, carteira); aqui é onde se age.
 */
export default async function LancamentosPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string }>;
}) {
  const session = await getEffectiveSession();
  if (!session) redirect("/login");
  if (await isClientPortalUser(session)) redirect("/meu-espaco");

  const role = (session.user as any)?.role as string;
  const isAdmin = role === "SUPER_ADMIN" || role === "ADMIN";
  if (!isAdmin && !can(session, "canViewFinanceiro")) redirect("/dashboard");

  const agencyId = (session.user as any)?.companyId as string | undefined;
  const isGlobal = role === "SUPER_ADMIN" && !agencyId;

  const sp = await searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.mes ?? "") ? sp.mes! : monthKey(new Date());
  const { from, to } = monthRange(month);

  const clients = await prisma.company.findMany({
    where: isGlobal ? { parentCompanyId: { not: null } } : { parentCompanyId: agencyId },
    select: { id: true, name: true, tradeName: true, billingNotes: true, website: true },
  });
  const clientIds = clients.map((c) => c.id);
  // Particularidades da cobrança — aparecem na linha da fila, no momento em
  // que a pessoa vai lançar.
  const clientNotes = new Map(clients.map((c) => [c.id, c.billingNotes] as const));
  // Domínio: às vezes é a única coisa que se lembra da conta.
  const clientSite = new Map(clients.map((c) => [c.id, c.website] as const));

  // Telefone pra falar com o cliente na hora de cobrar. Preferimos o contato
  // marcado como Financeiro; sem ele, o decisor; sem ele, qualquer contato
  // real (grupo não abre conversa direta no wa.me).
  const contatos = await prisma.companyContact.findMany({
    where: { companyId: { in: clientIds }, isGroup: false },
    select: { companyId: true, phone: true, name: true, role: true },
  });
  const PESO: Record<string, number> = { FINANCIAL: 0, DECISION_MAKER: 1, CONTACT: 2, TECHNICAL: 3 };
  const clientPhone = new Map<string, { phone: string; nome: string | null }>();
  for (const ct of [...contatos].sort((a, b) => (PESO[a.role] ?? 9) - (PESO[b.role] ?? 9))) {
    if (!clientPhone.has(ct.companyId)) {
      clientPhone.set(ct.companyId, { phone: ct.phone, nome: ct.name });
    }
  }
  // Fantasia na frente, razão social entre parênteses — ver `nomeCliente`.
  const clientName = new Map(clients.map((c) => [c.id, nomeCliente(c)] as const));

  const [contracts, invoicesOfMonth, skips, vendasDoMes, aReceber, vendasAtrasadas] = await Promise.all([
    prisma.clientService.findMany({
      where: { clientCompanyId: { in: clientIds }, isRecurring: true, status: "ATIVO" },
      select: {
        id: true, label: true, status: true, amountCents: true, billingCycle: true,
        renewsAt: true, clientCompanyId: true, isRecurring: true, billingDay: true,
        startedAt: true, endedAt: true, billingGroup: true,
      },
    }),
    prisma.clientInvoice.findMany({
      where: { clientCompanyId: { in: clientIds }, referenceMonth: month, status: { not: "CANCELADO" } },
      select: { amountCents: true, clientServiceId: true, items: { select: { clientServiceId: true } } },
    }),
    prisma.billingSkip.findMany({
      where: { month, clientService: { clientCompanyId: { in: clientIds } } },
      select: {
        id: true, reason: true, userName: true,
        clientService: { select: { id: true, label: true, clientCompanyId: true, amountCents: true } },
      },
    }),
    prisma.sale.findMany({
      where: {
        ...(isGlobal ? {} : { companyId: agencyId ?? "__none__" }),
        closedAt: { gte: from, lt: to },
      },
      orderBy: { valueCents: "desc" },
      select: {
        id: true, title: true, valueCents: true, kind: true, billingStatus: true, clientCompanyId: true,
        clientCompany: { select: { name: true, tradeName: true } },
        invoices: { select: { status: true, amountCents: true } },
      },
    }),
    // Cobranças em aberto que vencem nesta competência, MAIS as vencidas de
    // antes. É o que responde "o que eu tenho pra receber/cobrar este mês" —
    // inclusive a parcela 2/12 de uma venda já marcada como faturada, que sai
    // da fila de faturamento e não aparecia em lugar nenhum depois disso.
    prisma.clientInvoice.findMany({
      where: {
        clientCompanyId: { in: clientIds },
        status: "ABERTO",
        dueDate: { lt: to },
      },
      orderBy: { dueDate: "asc" },
      select: {
        id: true, description: true, amountCents: true, dueDate: true,
        installment: true, installments: true, clientCompanyId: true,
        sale: { select: { id: true, title: true } },
        clientService: { select: { label: true } },
        items: { select: { id: true } },
      },
    }),
    // Venda fechada antes desta competência e ainda sem cobrança — a TECNURBE
    // do mês passado precisa continuar aparecendo até ser faturada.
    //
    // Só VENDA entra aqui. Contrato recorrente atrasado ficou de fora de
    // propósito: a recorrência é derivada (todo mês é devido), então qualquer
    // mês anterior à adoção do sistema — ou faturado por fora — vira uma
    // enxurrada de falso atraso. A conferência do recorrente é por
    // competência, na fila do próprio mês.
    prisma.sale.findMany({
      where: {
        ...(isGlobal ? {} : { companyId: agencyId ?? "__none__" }),
        closedAt: { lt: from },
        invoices: { none: {} },
        billingStatus: { not: "DISPENSADO" },
      },
      orderBy: { closedAt: "asc" },
      take: 100,
      select: {
        id: true, title: true, valueCents: true, kind: true, closedAt: true, billingStatus: true,
        clientCompanyId: true,
        clientCompany: { select: { name: true, tradeName: true } },
      },
    }),
  ]);

  const faturadoPorContrato = billedServiceIds(invoicesOfMonth);
  const ignoradosIds = new Set(skips.map((s) => s.clientService.id));
  // Encerramento no passado tira da carteira mesmo com status esquecido em
  // Ativo — a data vale por si (mesma regra da Visão geral e da dueInMonth).
  const ativos = contracts.filter(
    (c) => !!c.amountCents && (!c.endedAt || monthKey(c.endedAt) >= month),
  );
  const devidos = ativos.filter((c) => dueInMonth(c, month) && !ignoradosIds.has(c.id));
  const pendentes = devidos.filter((c) => !faturadoPorContrato.has(c.id));

  // Venda RECORRENTE não é cobrada pela própria venda: a cobrança nasce do
  // contrato do cliente, todo mês, pela fila acima. Com contrato recorrente
  // ativo no cliente, ela está coberta — cobrá-la aqui como "sem cobrança" era
  // falso alarme. Sem contrato, a pendência é outra: falta cadastrá-lo.
  const clientesComContrato = new Set(ativos.map((c) => c.clientCompanyId));
  const coberta = (s: { kind: string; clientCompanyId: string | null }) =>
    s.kind === "RECORRENTE" && !!s.clientCompanyId && clientesComContrato.has(s.clientCompanyId);
  const faltaContrato = (s: { kind: string; clientCompanyId: string | null }) =>
    s.kind === "RECORRENTE" && !!s.clientCompanyId && !clientesComContrato.has(s.clientCompanyId);

  // Cliente cobrado pelo Bling fica na fila só pra acompanhar — não se fatura aqui.
  const locks = await blingBilledClients(clientIds);
  const [ano, mes] = month.split("-").map(Number);
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();

  const data: LancamentosData = {
    month,
    prevMonth: shiftMonth(month, -1),
    nextMonth: shiftMonth(month, 1),
    contratosAtivos: ativos.length,
    competencia: {
      previstoCents: devidos.reduce((s, c) => s + (c.amountCents ?? 0), 0),
      faturadoCents: invoicesOfMonth.reduce((s, i) => s + i.amountCents, 0),
      faltaFaturarCents: pendentes.reduce((s, c) => s + (c.amountCents ?? 0), 0),
    },
    pendentes: pendentes
      .map((c) => ({
        id: c.id,
        label: c.label,
        cliente: clientName.get(c.clientCompanyId) ?? "—",
        clienteId: c.clientCompanyId,
        amountCents: c.amountCents ?? 0,
        cycle: c.billingCycle ?? "MENSAL",
        billingDay: c.billingDay ?? null,
        grupo: cleanBillingGroup(c.billingGroup),
        // Mesmo vencimento que o "Faturar" usaria: dia do contrato ou o padrão 10.
        doBling: comesFromBling(locks, c.clientCompanyId, new Date(Date.UTC(ano, mes - 1, Math.min(c.billingDay ?? 10, ultimoDia), 12))),
        obs: clientNotes.get(c.clientCompanyId) ?? null,
        site: clientSite.get(c.clientCompanyId) ?? null,
        whatsapp: clientPhone.get(c.clientCompanyId)?.phone.replace(/\D/g, "") ?? null,
        contato: clientPhone.get(c.clientCompanyId)?.nome ?? null,
      }))
      .sort((a, b) => b.amountCents - a.amountCents),
    ignorados: skips.map((s) => ({
      skipId: s.id,
      serviceId: s.clientService.id,
      label: s.clientService.label,
      cliente: clientName.get(s.clientService.clientCompanyId) ?? "—",
      amountCents: s.clientService.amountCents ?? 0,
      reason: s.reason,
      por: s.userName,
    })),
    vendasDoMes: vendasDoMes.map((s) => ({
      id: s.id,
      title: s.title,
      cliente: s.clientCompany ? nomeCliente(s.clientCompany) : null,
      amountCents: s.valueCents,
      kind: s.kind,
      faturado: s.invoices.length > 0,
      // Parcelada só conta como paga quando TODAS as parcelas foram pagas —
      // 3 de 12 não é "pago", é andamento.
      pago: s.invoices.length > 0 && s.invoices.every((i) => i.status === "PAGO"),
      marcadoSemCobranca: s.billingStatus === "FATURADO" && s.invoices.length === 0 && !coberta(s),
    })),
    pontualAFaturarCents: vendasDoMes
      .filter((s) => s.invoices.length === 0 && !coberta(s))
      .reduce((n, s) => n + s.valueCents, 0),
    aReceber: aReceber.map((i) => ({
      id: i.id,
      clienteId: i.clientCompanyId,
      cliente: clientName.get(i.clientCompanyId) ?? "—",
      descricao: i.description,
      amountCents: i.amountCents,
      dueDate: i.dueDate.toISOString(),
      // "2/12" dito de forma explícita: é o que faz lembrar que existem 10
      // parcelas depois desta.
      parcela: i.installment && i.installments ? `${i.installment}/${i.installments}` : null,
      origem: i.sale ? ("venda" as const) : i.clientService || i.items.length > 0 ? ("contrato" as const) : ("avulsa" as const),
      whatsapp: clientPhone.get(i.clientCompanyId)?.phone.replace(/\D/g, "") ?? null,
      vencida: venceu(i.dueDate),
    })),
    vendasAtrasadas: vendasAtrasadas
      .filter((s) => !coberta(s))
      .map((s) => ({
        id: s.id,
        title: s.title,
        cliente: s.clientCompany ? nomeCliente(s.clientCompany) : null,
        amountCents: s.valueCents,
        kind: s.kind,
        closedAt: s.closedAt.toISOString(),
        // Marcada como faturada na esteira mas sem cobrança gerada: pendência
        // com causa diferente (faltou vincular o cliente).
        marcadoSemCobranca: s.billingStatus === "FATURADO" && !faltaContrato(s),
        clienteId: s.clientCompanyId,
        faltaContrato: faltaContrato(s),
      })),
  };

  return <LancamentosPanel data={data} />;
}
