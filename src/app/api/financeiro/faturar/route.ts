import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { can } from "@/lib/permissions";
import { dueInMonth } from "@/app/(admin)/financeiro/lib";
import { SPLIT_SERVICE_SELECT, billedServiceIds, billingGroupKey } from "@/lib/invoice-split";
import { blingBilledClients, comesFromBling } from "@/lib/bling-billing-lock";

/**
 * POST /api/financeiro/faturar
 * Body: { month: "YYYY-MM", serviceIds?: string[], dueDay?: number }
 *
 * Lança as cobranças dos contratos recorrentes devidos na competência —
 * o "dei baixa no faturamento do mês" que hoje só existia abrindo cada
 * empresa e criando a cobrança à mão, uma por uma.
 *
 * Sem `serviceIds`, fatura TODOS os pendentes do mês. Idempotente: contrato
 * que já tem cobrança na competência é pulado, então repetir a ação não
 * duplica nada (e serve de conferência — devolve quantos ficaram de fora).
 *
 * Serviços que saem no mesmo boleto (billingGroup) viram UMA cobrança com a
 * divisão dentro; marcar um deles lança o boleto inteiro. Cliente que já é
 * cobrado pelo Bling é pulado — a cobrança dele chega pelo sync.
 */
export async function POST(req: NextRequest) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const role = (session.user as any)?.role as string;
  const isAdmin = role === "SUPER_ADMIN" || role === "ADMIN";
  if (!isAdmin && !can(session, "canViewFinanceiro")) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }
  const agencyId = (session.user as any)?.companyId as string | undefined;
  const isGlobal = role === "SUPER_ADMIN" && !agencyId;

  const body = await req.json().catch(() => ({}));
  const month = String(body?.month ?? "");
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: "Competência inválida" }, { status: 400 });
  }
  const onlyIds: string[] | null = Array.isArray(body?.serviceIds) && body.serviceIds.length > 0
    ? body.serviceIds.map(String)
    : null;

  // Vencimento cai DENTRO da competência — cobrança recorrente vence no mês de
  // referência, não "hoje + N". O dia do corpo é só o padrão de quem não tem
  // `billingDay` combinado no contrato; mês curto puxa pro último dia.
  const [y, m] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const fallbackDay = Math.min(Math.max(parseInt(String(body?.dueDay ?? 10), 10) || 10, 1), lastDay);
  const dueDateFor = (billingDay: number | null) => {
    const day = Math.min(Math.max(billingDay ?? fallbackDay, 1), lastDay);
    return new Date(Date.UTC(y, m - 1, day, 12, 0, 0));
  };

  // Carteira da agência — o mesmo escopo da Visão geral.
  const clients = await prisma.company.findMany({
    where: isGlobal ? { parentCompanyId: { not: null } } : { parentCompanyId: agencyId },
    select: { id: true },
  });
  const clientIds = clients.map((c) => c.id);
  if (clientIds.length === 0) {
    return NextResponse.json({ created: 0, skipped: 0, totalCents: 0 });
  }

  const [contracts, existing, skips] = await Promise.all([
    prisma.clientService.findMany({
      where: {
        clientCompanyId: { in: clientIds },
        isRecurring: true,
        status: "ATIVO",
      },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }],
      select: { ...SPLIT_SERVICE_SELECT, billingDay: true },
    }),
    prisma.clientInvoice.findMany({
      where: { clientCompanyId: { in: clientIds }, referenceMonth: month, status: { not: "CANCELADO" } },
      select: { clientServiceId: true, items: { select: { clientServiceId: true } } },
    }),
    // Ignorados desta competência: nem o "Faturar todos" passa por cima —
    // ignorar com motivo e o lote cobrar mesmo assim seria pior que não ter
    // o recurso.
    prisma.billingSkip.findMany({
      where: { month, clientService: { clientCompanyId: { in: clientIds } } },
      select: { clientServiceId: true },
    }),
  ]);

  const jaFaturado = billedServiceIds(existing);
  const ignorados = new Set(skips.map((s) => s.clientServiceId));

  // Mesmo filtro da tela: só contrato com valor e devido nesta competência.
  const devidos = contracts.filter(
    (c) => !!c.amountCents && dueInMonth(c, month) && !jaFaturado.has(c.id) && !ignorados.has(c.id),
  );

  // Um boleto por serviço, ou por grupo de serviços do mesmo cliente.
  const boletos = new Map<string, typeof devidos>();
  for (const c of devidos) {
    const grupo = billingGroupKey(c.billingGroup);
    const key = grupo ? `${c.clientCompanyId}|${grupo}` : c.id;
    boletos.set(key, [...(boletos.get(key) ?? []), c]);
  }

  const locks = await blingBilledClients(clientIds);
  const pedidos = [...boletos.values()].filter((b) => !onlyIds || b.some((c) => onlyIds.includes(c.id)));
  const alvo = pedidos
    .map((servicos) => {
      const dia = servicos.find((c) => c.billingDay)?.billingDay ?? null;
      return {
        servicos,
        clientCompanyId: servicos[0].clientCompanyId,
        description: servicos.map((c) => c.label).join(" + "),
        amountCents: servicos.reduce((n, c) => n + (c.amountCents ?? 0), 0),
        dueDate: dueDateFor(dia),
      };
    })
    .filter((b) => !comesFromBling(locks, b.clientCompanyId, b.dueDate));
  const doBling = pedidos.length - alvo.length;
  const skipped = Math.max(0, (onlyIds ? onlyIds.length : contracts.length) - alvo.reduce((n, b) => n + b.servicos.length, 0));

  if (alvo.length === 0) {
    if (onlyIds && doBling > 0) {
      return NextResponse.json(
        { error: "Este cliente é cobrado pelo Bling: a cobrança aparece aqui sozinha depois de gerada lá." },
        { status: 409 },
      );
    }
    return NextResponse.json({ created: 0, skipped, doBling, totalCents: 0 });
  }

  const criadas = await prisma.$transaction(
    alvo.map((b) =>
      prisma.clientInvoice.create({
        data: {
          clientCompanyId: b.clientCompanyId,
          clientServiceId: b.servicos.length === 1 ? b.servicos[0].id : null,
          description: b.description,
          referenceMonth: month,
          amountCents: b.amountCents,
          dueDate: b.dueDate,
          status: "ABERTO",
          provider: "manual",
          ...(b.servicos.length > 1 && {
            items: {
              create: b.servicos.map((c, order) => ({
                clientServiceId: c.id, label: c.label, serviceName: c.service?.name ?? null, amountCents: c.amountCents ?? 0, order,
              })),
            },
          }),
        },
        select: { id: true },
      }),
    ),
  );

  // Trilha: uma linha por contrato lançado, no cliente certo — é o que
  // responde "quem faturou isso e quando" na conferência.
  const userName = (session.user as any)?.name ?? (session.user as any)?.email ?? null;
  await prisma.financeLog
    .createMany({
      data: alvo.flatMap((b) =>
        b.servicos.map((c) => ({
          companyId: agencyId ?? "GLOBAL",
          clientCompanyId: c.clientCompanyId,
          entity: "COBRANCA",
          entityId: c.id,
          action: "FATURADO",
          description: `Lote de ${month}`,
          meta: {
            contrato: c.label, competencia: month, valorCents: c.amountCents ?? 0,
            ...(b.servicos.length > 1 && { boleto: b.description, boletoCents: b.amountCents }),
          },
          userName,
        })),
      ),
    })
    .catch((e) => console.error("[finance-log lote]", e));

  return NextResponse.json({
    created: criadas.length,
    skipped,
    doBling,
    totalCents: alvo.reduce((n, b) => n + b.amountCents, 0),
  });
}
