import type { PlanInterestStatus } from "@/lib/plan-interest";
import type { PlanInterestView } from "@/lib/plan-interest-server";

// Quem abriu os planos, quem clicou em contratar e no que deu (30 dias).

const WHEN = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

const STATUS: Record<PlanInterestStatus, { label: string; cls: string }> = {
  contratou: { label: "Contratou", cls: "text-emerald-300" },
  "nao-abriu": { label: "O pagamento não abriu", cls: "text-red-300" },
  "nao-concluiu": { label: "Abriu o pagamento e não concluiu", cls: "text-amber-300" },
  "so-viu": { label: "Só viu os planos", cls: "text-slate-400" },
};

export default function InteressePlanos({ rows }: { rows: PlanInterestView[] }) {
  const count = (f: (r: PlanInterestView) => boolean) => rows.filter(f).length;
  const cards = [
    ["Viram os planos", count((r) => r.views > 0)],
    ["Clicaram em contratar", count((r) => r.clicks > 0)],
    ["Pagamento não abriu", count((r) => r.status === "nao-abriu")],
    ["Contrataram", count((r) => r.status === "contratou")],
  ] as const;

  return (
    <section id="interesse" className="mt-8">
      <h2 className="text-white font-bold">Interesse nos planos</h2>
      <p className="text-slate-500 text-sm mt-0.5">Empresas que abriram os planos ou clicaram em contratar nos últimos 30 dias.</p>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mt-4">
        {cards.map(([label, value]) => (
          <div key={label} className="bg-[#0f1623] border border-[#1e2d45] rounded-xl p-3">
            <div className="text-slate-500 text-[11px]">{label}</div>
            <div className="text-white text-xl font-bold">{value}</div>
            <div className="text-slate-600 text-[11px]">empresas</div>
          </div>
        ))}
      </div>
      <div className="mt-4 bg-[#0f1623] border border-[#1e2d45] rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500 border-b border-[#1e2d45]">
              <th className="px-3 py-2.5 font-semibold">Empresa</th>
              <th className="px-3 py-2.5 font-semibold text-right">Viu os planos</th>
              <th className="px-3 py-2.5 font-semibold text-right">Clicou em contratar</th>
              <th className="px-3 py-2.5 font-semibold">Plano</th>
              <th className="px-3 py-2.5 font-semibold">Situação</th>
              <th className="px-3 py-2.5 font-semibold">Último clique</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1e2d45]">
            {rows.length === 0 && (
              <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-500">Ninguém abriu os planos ainda.</td></tr>
            )}
            {rows.map((r) => {
              const wa = r.phone?.replace(/\D/g, "");
              return (
                <tr key={r.companyId} className="hover:bg-[#131c2c] align-top">
                  <td className="px-3 py-2.5">
                    <div className="text-white font-medium">{r.company}</div>
                    <div className="text-[11px] text-slate-500">
                      {[r.user?.name, r.user?.email].filter(Boolean).join(" · ")}
                      {wa && (
                        <a href={`https://wa.me/${wa.length <= 11 ? `55${wa}` : wa}`} target="_blank" rel="noopener noreferrer" className="ml-1 text-emerald-300 hover:underline">
                          Chamar no WhatsApp
                        </a>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-200">{r.views}</td>
                  <td className="px-3 py-2.5 text-right text-slate-200">{r.clicks}</td>
                  <td className="px-3 py-2.5 text-slate-300 text-xs">{r.planLabel ? `${r.planLabel} · ${r.method === "pix" ? "Pix" : "cartão"}` : "—"}</td>
                  <td className="px-3 py-2.5 text-xs">
                    <span className={STATUS[r.status].cls}>{STATUS[r.status].label}</span>
                    {r.error && <div className="mt-0.5 max-w-xs text-[11px] text-slate-500 line-clamp-2" title={r.error}>{r.error}</div>}
                  </td>
                  <td className="px-3 py-2.5 text-slate-500 text-xs whitespace-nowrap">{WHEN.format(r.lastAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
