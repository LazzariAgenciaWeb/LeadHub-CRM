"use client";

import { useState } from "react";
import { formatMinutos } from "@/lib/work-time-format";

export type Linha = { kind: "TAG" | "SERVICE" | "CHAMADO"; key: string; nome: string; info: string; minutes: number | null };

const inCls = "w-28 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2.5 py-1.5 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-indigo-500";

function LinhaTempo({ l }: { l: Linha }) {
  const [valor, setValor] = useState(l.minutes ? formatMinutos(l.minutes).replace(" ", "") : "");
  const [salvo, setSalvo] = useState(l.minutes);
  const [estado, setEstado] = useState<"" | "salvando" | "ok" | "erro">("");

  async function salvar() {
    const atual = salvo ? formatMinutos(salvo).replace(" ", "") : "";
    if (valor.trim() === atual) return;
    setEstado("salvando");
    const res = await fetch("/api/tempo-estimado", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: l.kind, key: l.key, tempo: valor }),
    }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok) { setEstado("erro"); return; }
    setSalvo(d?.minutes ?? null);
    setValor(d?.minutes ? formatMinutos(d.minutes).replace(" ", "") : "");
    setEstado("ok");
    setTimeout(() => setEstado(""), 1500);
  }

  return (
    <li className="flex items-center gap-3 px-3 py-2 border-b border-[#1e2d45] last:border-0">
      <span className="flex-1 min-w-0">
        <span className="text-slate-200 text-sm">{l.nome}</span>
        {l.info && <span className="text-slate-600 text-xs ml-2">{l.info}</span>}
      </span>
      <span className="text-[11px] w-14 text-right">
        {estado === "salvando" && <span className="text-slate-500">salvando…</span>}
        {estado === "ok" && <span className="text-emerald-400">salvo</span>}
        {estado === "erro" && <span className="text-red-400">não salvou</span>}
      </span>
      <input
        value={valor}
        onChange={(e) => setValor(e.target.value)}
        onBlur={salvar}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        placeholder="—"
        aria-label={`Tempo médio de ${l.nome}`}
        className={inCls}
      />
    </li>
  );
}

function Bloco({ titulo, sub, linhas }: { titulo: string; sub: string; linhas: Linha[] }) {
  return (
    <section className="mb-6">
      <h2 className="text-slate-200 font-semibold text-sm">{titulo}</h2>
      <p className="text-slate-500 text-xs mb-2">{sub}</p>
      {linhas.length === 0
        ? <p className="text-slate-600 text-sm">Nada por aqui ainda.</p>
        : <ul className="bg-[#0f1623] border border-[#1e2d45] rounded-xl">{linhas.map((l) => <LinhaTempo key={l.kind + l.key} l={l} />)}</ul>}
    </section>
  );
}

export default function TempoEstimadoEditor({ tags, servicos, chamado }: { tags: Linha[]; servicos: Linha[]; chamado: Linha }) {
  return (
    <>
      <Bloco titulo="Por etiqueta" sub="O tipo de peça: Reels, Carrossel, Stories… É o mais preciso." linhas={tags} />
      <Bloco titulo="Por serviço" sub="Vale para a tarefa sem etiqueta com tempo, pelo serviço da etapa dela." linhas={servicos} />
      <Bloco titulo="Chamados" sub="Tempo médio de cada pedido (chamado) resolvido no mês." linhas={[chamado]} />
    </>
  );
}
