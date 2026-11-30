"use client";

import { useState } from "react";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { formatMinutos } from "@/lib/work-time-format";

// "Pro relatório do cliente": o resumo em linguagem simples (a IA rascunha, a
// equipe revisa) e o tempo estimado desta tarefa. Grava sozinho ao sair do campo.
export default function TaskClientReportFields({ projectId, taskId, initialSummary, initialMinutes, defaultMinutes, inCls }: {
  projectId: string;
  taskId: string;
  initialSummary: string | null;
  initialMinutes: number | null;
  defaultMinutes: number | null; // padrão pelo tipo de trabalho (etiqueta/serviço)
  inCls: string;
}) {
  const fmt = (m: number | null) => (m ? formatMinutos(m).replace(" ", "") : "");
  const [resumo, setResumo] = useState(initialSummary ?? "");
  const [resumoSalvo, setResumoSalvo] = useState(initialSummary ?? "");
  const [tempo, setTempo] = useState(fmt(initialMinutes));
  const [tempoSalvo, setTempoSalvo] = useState(fmt(initialMinutes));
  const [gerando, setGerando] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function patch(body: Record<string, unknown>) {
    const res = await fetch(`/api/projetos/${projectId}/tasks/${taskId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }).catch(() => null);
    return !!res?.ok;
  }

  async function salvarResumo() {
    if (resumo.trim() === resumoSalvo.trim()) return;
    if (await patch({ clientSummary: resumo })) { setResumoSalvo(resumo); setMsg("Resumo salvo"); }
    else setMsg("Não foi possível salvar o resumo");
  }

  async function salvarTempo() {
    if (tempo.trim() === tempoSalvo) return;
    const res = await fetch(`/api/projetos/${projectId}/tasks/${taskId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ estimatedMinutes: tempo }),
    }).catch(() => null);
    if (!res?.ok) { setMsg("Não foi possível salvar o tempo"); return; }
    const t = await res.json().catch(() => null);
    const min = (t?.estimatedMinutes ?? null) as number | null;
    const novo = fmt(min);
    setTempo(novo); setTempoSalvo(novo);
    setMsg(min ? "Tempo salvo" : tempo.trim() ? "Não entendi o tempo (use 2h, 1h30, 45min)" : "Tempo limpo: usa o padrão");
  }

  async function gerar() {
    setGerando(true); setMsg(null);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${taskId}/resumo-cliente`, { method: "POST" }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setGerando(false);
    if (!res?.ok || !d?.texto) { setMsg(d?.error ?? "A IA não respondeu."); return; }
    setResumo(d.texto);
    setMsg("Rascunho da IA: revise e clique fora do campo para salvar");
  }

  return (
    <div className="rounded-xl border border-[#1e2d45] bg-[#0a0f1a]/60 p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-slate-400 text-xs font-semibold uppercase tracking-wide">Pro relatório do cliente</span>
        {msg && <span className="text-[10px] text-slate-500">{msg}</span>}
      </div>
      <div>
        <div className="flex items-center justify-between mb-1">
          <label htmlFor={`resumo-${taskId}`} className="text-slate-500 text-[11px]">Resumo em linguagem simples</label>
          <button type="button" onClick={gerar} disabled={gerando}
            className="flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200 disabled:opacity-50">
            <Sparkles className="w-3 h-3" /> {gerando ? "Gerando…" : resumo ? "Gerar de novo com IA" : "Gerar com IA"}
          </button>
        </div>
        <textarea
          id={`resumo-${taskId}`}
          value={resumo}
          onChange={(e) => setResumo(e.target.value)}
          onBlur={salvarResumo}
          rows={3}
          placeholder="O que fizemos e por que ajuda o negócio, sem termos técnicos. Aparece no topo da tarefa no relatório."
          className={`${inCls} resize-y`}
        />
      </div>
      <div className="flex items-center gap-3">
        <label htmlFor={`tempo-${taskId}`} className="text-slate-500 text-[11px] shrink-0">Tempo estimado</label>
        <input
          id={`tempo-${taskId}`}
          value={tempo}
          onChange={(e) => setTempo(e.target.value)}
          onBlur={salvarTempo}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          placeholder={defaultMinutes ? `padrão ${formatMinutos(defaultMinutes)}` : "ex.: 2h, 1h30, 45min"}
          className={`${inCls} max-w-[160px]`}
        />
        <span className="text-[10px] text-slate-600">
          {defaultMinutes ? "Vazio = usa o padrão do tipo de trabalho." : <>Sem padrão pra este tipo. <Link href="/projetos/tempo-estimado" className="underline hover:text-slate-400">Definir tempos</Link></>}
        </span>
      </div>
    </div>
  );
}
