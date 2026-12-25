"use client";

import { useEffect, useState } from "react";
import { ArrowRight, BarChart3, Check, ClipboardList, CreditCard, Globe, Loader2 } from "lucide-react";

// Plano da Página. No Grátis é o convite de upgrade, que só aparece na última
// etapa: enquanto a pessoa preenche, oferta confunde. Os preços e o pagamento
// (Stripe) abrem em "Conhecer os planos".
// Nos pagos, abre o portal (cartão, faturas, cancelamento).
// ?assinar=PAGINA_PRO (vindo do botão do site) abre o pagamento sozinho.

export interface PlanoPaginaInfo {
  label: string;
  free: boolean;
  /** Já paga pela Stripe: tem portal pra gerenciar. */
  manage: boolean;
  offers: { tier: string; label: string; price: number; annualTotal: number }[];
  /** Anual pago no Pix: até quando vale e qual plano renovar. */
  pix?: { until: string; tier: string; total: number } | null;
}

const EXTRAS = [
  { Icon: ClipboardList, name: "Formulário de atendimento", desc: "o cliente responde algumas perguntas e deixa nome e telefone." },
  { Icon: BarChart3, name: "Medição completa", desc: "veja de onde vêm as visitas e quais botões são mais clicados." },
  { Icon: Globe, name: "Seu próprio domínio", desc: "a página vira site em www.suaempresa.com.br." },
] as const;

/** O que cada plano acrescenta à PÁGINA (só o que já funciona hoje). */
const PLAN_ITEMS: Record<string, string[]> = {
  ORGANIZATION: ["Formulário de atendimento", "Medição completa: origem e cliques por botão", "Agenda e serviços com foto", "Botões sem limite", "Sem a marca GoHub"],
  ESSENCIAL: ["Tudo do Organization", "Página no seu próprio domínio", "CRM para acompanhar os contatos"],
};

const brl = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;

export default function PlanoPagina({ plan, showOffers = true }: { plan: PlanoPaginaInfo; showOffers?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Veio do site para assinar: mostra os planos em qualquer etapa. */
  const [wantsPlan, setWantsPlan] = useState(false);
  const [open, setOpen] = useState(false);

  async function go(path: string, body: unknown, key: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.url) {
        window.location.assign(j.url);
        return;
      }
      setError(
        res.status === 503
          ? "O pagamento online ainda não está ativo. Fale com a gente pelo WhatsApp para assinar."
          : j.error ?? "Não deu para abrir o pagamento agora. Tente de novo.",
      );
    } catch {
      setError("Sem conexão. Tente de novo.");
    }
    setBusy(null);
  }

  const subscribe = (tier: string) => go("/api/billing/checkout", { tier, cycle: "monthly" }, tier);
  const payPix = (tier: string) => go("/api/billing/checkout", { tier, cycle: "annual", method: "pix" }, `pix-${tier}`);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const assinatura = q.get("assinatura");
    const assinar = q.get("assinar");
    if (!assinatura && !assinar) return;
    // Fora do ciclo do efeito; o cleanup cancela a 1ª execução do modo dev.
    const t = setTimeout(() => {
      window.history.replaceState(null, "", window.location.pathname);
      setWantsPlan(true);
      if (assinatura === "ok") setNotice("Pagamento recebido! Seu plano é atualizado em instantes. Se ainda aparecer Grátis, recarregue a página daqui a pouco.");
      if (assinatura === "cancelada") setNotice("O pagamento não foi concluído. Você pode assinar quando quiser.");
      if (assinar && plan.free && plan.offers.some((o) => o.tier === assinar)) void subscribe(assinar);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (plan.free && !showOffers && !wantsPlan) return null;

  if (plan.free) {
    const expanded = open || wantsPlan;
    return (
      <section className="mb-5 rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-4">
        <h2 className="text-white font-semibold">Sua página pode fazer mais</h2>
        <p className="mt-0.5 text-xs text-slate-400">É opcional. A página grátis funciona do mesmo jeito.</p>
        <ul className="mt-3 space-y-2 text-xs text-slate-300">
          {EXTRAS.map(({ Icon, name, desc }) => (
            <li key={name} className="flex gap-2">
              <Icon className="mt-0.5 h-4 w-4 flex-shrink-0 text-indigo-300" />
              <span><strong className="text-white">{name}:</strong> {desc}</span>
            </li>
          ))}
        </ul>
        {!expanded && (
          <button
            type="button"
            aria-expanded={false}
            onClick={() => {
              setOpen(true);
              // Só para a agência saber quem se interessou; se falhar, nada muda.
              void fetch("/api/billing/interesse", { method: "POST", keepalive: true }).catch(() => {});
            }}
            className="mt-4 inline-flex items-center gap-2 rounded-lg border border-indigo-400/50 px-4 py-2 text-sm font-semibold text-indigo-200 hover:bg-indigo-500/15"
          >
            Conhecer os planos <ArrowRight className="h-4 w-4" />
          </button>
        )}
        {expanded && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {plan.offers.map((o) => (
              <div key={o.tier} className="flex flex-col rounded-lg border border-[#1e2d45] bg-[#0b111c] p-3">
                <p className="text-sm font-semibold text-white">{o.label}</p>
                <p className="text-white"><span className="text-lg font-bold">{brl(o.price)}</span><span className="text-xs text-slate-400"> por mês</span></p>
                <ul className="mt-2 mb-3 flex-1 space-y-1 text-xs text-slate-300">
                  {(PLAN_ITEMS[o.tier] ?? []).map((item) => (
                    <li key={item} className="flex gap-1.5">
                      <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-400" /> {item}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => subscribe(o.tier)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
                >
                  {busy === o.tier && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Contratar {o.label}
                </button>
                <button type="button" disabled={!!busy} onClick={() => payPix(o.tier)} className="mt-2 text-xs text-slate-300 underline underline-offset-2 disabled:opacity-60">
                  {busy === `pix-${o.tier}` ? "Abrindo…" : `ou 12 meses no Pix por ${brl(o.annualTotal)}`}
                </button>
              </div>
            ))}
          </div>
        )}
        {notice && <p className="mt-3 text-xs text-emerald-300">{notice}</p>}
        {error && <p className="mt-3 text-xs text-amber-300">{error}</p>}
      </section>
    );
  }

  return (
    <section className="mb-5 rounded-xl border border-[#1e2d45] bg-[#0f1623] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-slate-500">Seu plano</p>
          <p className="text-white font-semibold">{plan.label}</p>
        </div>
        {plan.manage ? (
          <button
            type="button"
            disabled={!!busy}
            onClick={() => go("/api/billing/portal", {}, "portal")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3a55] px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-[#161f30] disabled:opacity-60"
          >
            {busy === "portal" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CreditCard className="h-3.5 w-3.5" />}
            Gerenciar assinatura
          </button>
        ) : null}
      </div>
      {plan.pix && (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-400">
          <span>Anual no Pix, válido até {new Date(plan.pix.until).toLocaleDateString("pt-BR")}. O Pix não renova sozinho.</span>
          <button type="button" disabled={!!busy} onClick={() => payPix(plan.pix!.tier)} className="font-semibold text-fuchsia-300 underline underline-offset-2 disabled:opacity-60">
            {busy?.startsWith("pix-") ? "Abrindo…" : `Renovar no Pix · ${brl(plan.pix.total)}`}
          </button>
        </div>
      )}
      {notice && <p className="mt-2 text-xs text-emerald-300">{notice}</p>}
      {error && <p className="mt-2 text-xs text-amber-300">{error}</p>}
    </section>
  );
}
