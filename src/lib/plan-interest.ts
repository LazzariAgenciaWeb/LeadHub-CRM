/**
 * Interesse nos planos: quem abriu "Conhecer os planos", quem clicou em
 * contratar e no que deu. Fica em BillingEvent, na mesma trilha dos pagamentos,
 * então dá para ver o caminho inteiro de cada empresa.
 *
 * Aqui só ficam as regras puras — ver scripts/test-plan-interest.ts.
 */

/** Abriu a comparação de planos. */
export const PLANS_VIEWED = "plans_viewed";
/** Clicou em contratar e a Stripe abriu o pagamento. */
export const CHECKOUT_STARTED = "checkout_started";
/** Clicou em contratar e o pagamento não abriu (motivo em metadata.error). */
export const CHECKOUT_FAILED = "checkout_failed";
/** O dinheiro entrou ou a assinatura começou. */
const PAID_TYPES = ["subscribed", "upgraded", "payment_succeeded", "pix_annual_paid"];

export const PLAN_INTEREST_TYPES = [PLANS_VIEWED, CHECKOUT_STARTED, CHECKOUT_FAILED, ...PAID_TYPES];

export type PlanInterestStatus = "contratou" | "nao-abriu" | "nao-concluiu" | "so-viu";

export interface PlanInterestEvent {
  companyId: string;
  type: string;
  toPlan: string | null;
  metadata: unknown;
  createdAt: Date;
}

export interface PlanInterestRow {
  companyId: string;
  views: number;
  clicks: number;
  /** Último plano em que clicou para contratar. */
  tier: string | null;
  method: "pix" | "cartao" | null;
  user: { name: string | null; email: string | null } | null;
  status: PlanInterestStatus;
  error: string | null;
  lastAt: Date;
}

const text = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Uma linha por empresa, a mais recente primeiro. Quem só pagou, sem clique nosso, fica fora. */
export function summarizePlanInterest(events: PlanInterestEvent[]): PlanInterestRow[] {
  const byCompany = new Map<string, PlanInterestEvent[]>();
  for (const e of events) byCompany.set(e.companyId, [...(byCompany.get(e.companyId) ?? []), e]);

  const rows: PlanInterestRow[] = [];
  for (const [companyId, list] of byCompany) {
    const sorted = [...list].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const own = sorted.filter((e) => !PAID_TYPES.includes(e.type));
    if (own.length === 0) continue;
    const clicks = own.filter((e) => e.type !== PLANS_VIEWED);
    const click = clicks.at(-1);
    const started = clicks.find((e) => e.type === CHECKOUT_STARTED);
    // Só conta como contratação o que veio depois de o pagamento abrir.
    const paid = !!started && sorted.some((e) => PAID_TYPES.includes(e.type) && e.createdAt >= started.createdAt);
    const meta = (own.at(-1)!.metadata ?? {}) as Record<string, unknown>;
    const clickMeta = (click?.metadata ?? {}) as Record<string, unknown>;
    const status: PlanInterestStatus = paid ? "contratou" : !click ? "so-viu" : click.type === CHECKOUT_FAILED ? "nao-abriu" : "nao-concluiu";
    rows.push({
      companyId,
      views: own.length - clicks.length,
      clicks: clicks.length,
      tier: click?.toPlan ?? null,
      method: click ? (clickMeta.method === "pix" ? "pix" : "cartao") : null,
      user: text(meta.userName) || text(meta.userEmail) ? { name: text(meta.userName), email: text(meta.userEmail) } : null,
      status,
      error: status === "nao-abriu" ? text(clickMeta.error) : null,
      lastAt: own.at(-1)!.createdAt,
    });
  }
  return rows.sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
}
