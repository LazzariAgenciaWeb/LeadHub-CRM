import { prisma } from "@/lib/prisma";
import { PLANS, type PlanTier } from "@/lib/plans";
import { CHECKOUT_FAILED, CHECKOUT_STARTED, PLANS_VIEWED, PLAN_INTEREST_TYPES, summarizePlanInterest } from "@/lib/plan-interest";

interface Who { companyId: string; userName?: string | null; userEmail?: string | null }

/** Registro nunca pode atrapalhar a contratação: falhou, só vai para o log. */
async function record(type: string, who: Who, toPlan: string | null, extra: Record<string, string> = {}) {
  await prisma.billingEvent
    .create({
      data: {
        companyId: who.companyId,
        type,
        toPlan,
        metadata: { ...(who.userName ? { userName: who.userName } : {}), ...(who.userEmail ? { userEmail: who.userEmail } : {}), ...extra },
      },
    })
    .catch((e: unknown) => console.error("[plan-interest]", e instanceof Error ? e.message : e));
}

/** Abrir e fechar várias vezes seguidas conta uma vez só. */
export async function recordPlansViewed(who: Who) {
  const recent = await prisma.billingEvent.findFirst({
    where: { companyId: who.companyId, type: PLANS_VIEWED, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } },
    select: { id: true },
  });
  if (!recent) await record(PLANS_VIEWED, who, null);
}

export const recordCheckoutStarted = (who: Who, tier: string, method: "pix" | "cartao") =>
  record(CHECKOUT_STARTED, who, tier, { method });

export const recordCheckoutFailed = (who: Who, tier: string, method: "pix" | "cartao", error: string) =>
  record(CHECKOUT_FAILED, who, tier, { method, error: error.slice(0, 300) });

/** Painel da agência: interesse nos planos nos últimos dias, por empresa. */
export async function getPlanInterest(days = 30) {
  const events = await prisma.billingEvent.findMany({
    where: { type: { in: PLAN_INTEREST_TYPES }, createdAt: { gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) } },
    select: { companyId: true, type: true, toPlan: true, metadata: true, createdAt: true },
  });
  const rows = summarizePlanInterest(events);
  const companies = await prisma.company.findMany({
    where: { id: { in: rows.map((r) => r.companyId) } },
    select: { id: true, name: true, tradeName: true, phone: true },
  });
  const byId = new Map(companies.map((c) => [c.id, c]));
  return rows.map((r) => {
    const c = byId.get(r.companyId);
    return {
      ...r,
      company: c?.tradeName ?? c?.name ?? "Empresa",
      phone: c?.phone ?? null,
      planLabel: r.tier ? PLANS[r.tier as PlanTier]?.label ?? r.tier : null,
    };
  });
}

export type PlanInterestView = Awaited<ReturnType<typeof getPlanInterest>>[number];
