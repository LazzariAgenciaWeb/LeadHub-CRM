"use client";

import { useCallback, useEffect, useState } from "react";
import { Brain, Check, Lightbulb, X } from "lucide-react";

/**
 * Sugestões do assistente esperando aprovação (proativo). Some quando não há
 * nenhuma. Nada é executado sem o clique em Aprovar. `refreshKey` muda quando
 * o chat fez alguma ação (a sugestão pode ter sido aprovada por lá).
 */

type Suggestion = { id: string; kind: string; title: string; detail: string | null };
type Outcome = { ok: boolean; text: string };

export default function SuggestionsCard({ refreshKey, onChanged }: { refreshKey: number; onChanged: () => void }) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const load = useCallback(() => fetch("/api/assistente/sugestoes")
    .then((r) => (r.ok ? r.json() : { items: [] }))
    .then((j: { items?: Suggestion[] }) => setItems(j.items ?? []))
    .catch(() => {}), []);
  useEffect(() => { void load(); }, [load, refreshKey]);

  async function resolve(s: Suggestion, action: "approve" | "dismiss") {
    if (busy) return;
    setBusy(s.id); setOutcome(null);
    try {
      const r = await fetch(`/api/assistente/sugestoes/${s.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const j = await r.json().catch(() => ({}));
      setOutcome(r.ok ? { ok: true, text: j.message ?? "Feito." } : { ok: false, text: j.error ?? "Não consegui." });
      await load();
      if (r.ok && action === "approve") onChanged();
    } catch {
      setOutcome({ ok: false, text: "Erro de conexão." });
    } finally { setBusy(null); }
  }

  if (!items.length && !outcome) return null;

  return (
    <div className="bg-[#0f1623] border border-amber-500/30 rounded-2xl overflow-hidden">
      {items.length > 0 && (
        <>
          <div className="px-4 py-2.5 border-b border-[#1e2d45] flex items-center gap-2">
            <Lightbulb className="w-4 h-4 text-amber-300" />
            <span className="text-sm font-semibold text-white">Sugestões do assistente</span>
            <span className="text-[11px] text-slate-500">só faço se você aprovar</span>
          </div>
          <div className="divide-y divide-[#1e2d45]">
            {items.map((s) => (
              <div key={s.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3">
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-slate-100 flex items-start gap-2">
                    {s.kind === "MEMORIA" && <Brain className="w-4 h-4 text-fuchsia-300 flex-shrink-0 mt-0.5" />}
                    <span>{s.title}</span>
                  </div>
                  {s.detail && (
                    <>
                      <button onClick={() => setOpen(open === s.id ? null : s.id)} className="text-[11px] text-slate-500 hover:text-slate-300 underline mt-0.5">{open === s.id ? "esconder detalhes" : "ver detalhes"}</button>
                      {open === s.id && <div className="text-xs text-slate-400 whitespace-pre-line mt-1.5 bg-[#0a1120] border border-[#1e2d45] rounded-lg px-3 py-2">{s.detail}</div>}
                    </>
                  )}
                </div>
                <div className="flex gap-2 flex-shrink-0">
                  <button onClick={() => resolve(s, "approve")} disabled={!!busy} className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-amber-500 text-black font-semibold hover:bg-amber-400 disabled:opacity-40"><Check className="w-3.5 h-3.5" />{busy === s.id ? "Fazendo…" : "Aprovar"}</button>
                  <button onClick={() => resolve(s, "dismiss")} disabled={!!busy} className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-300 hover:text-white disabled:opacity-40"><X className="w-3.5 h-3.5" />Dispensar</button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {outcome && (
        <div className={`px-4 py-2 text-xs flex items-center justify-between gap-3 ${items.length ? "border-t border-[#1e2d45]" : ""} ${outcome.ok ? "text-emerald-300" : "text-red-300"}`}>
          <span className="min-w-0 break-words">{outcome.text}</span>
          <button onClick={() => setOutcome(null)} title="Fechar" className="text-slate-500 hover:text-white flex-shrink-0"><X className="w-3.5 h-3.5" /></button>
        </div>
      )}
    </div>
  );
}
