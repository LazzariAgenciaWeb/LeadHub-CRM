"use client";

import { useState } from "react";

// Botão "Link do relatório" na tela do cliente: gera (se ainda não existe) o
// link público do relatório mensal, copia pra área de transferência e deixa
// abrir ou revogar. Mesmo padrão do link do painel do projeto.
export default function ReportLinkButton({ companyId, initialToken }: { companyId: string; initialToken: string | null }) {
  const [token, setToken] = useState(initialToken);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const url = token ? `${typeof window !== "undefined" ? window.location.origin : ""}/relatorio/${token}` : null;

  async function gerarECopiar() {
    setBusy(true); setMsg(null);
    try {
      let t = token;
      if (!t) {
        const res = await fetch(`/api/companies/${companyId}/relatorio-link`, { method: "POST" });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "Não foi possível gerar o link");
        t = j.reportToken as string;
        setToken(t);
      }
      await navigator.clipboard.writeText(`${window.location.origin}/relatorio/${t}`).catch(() => {});
      setMsg("Link copiado");
      setOpen(true);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Erro ao gerar o link");
    } finally {
      setBusy(false);
    }
  }

  async function revogar() {
    if (!confirm("Revogar o link? Quem tiver o link antigo não consegue mais abrir o relatório.")) return;
    setBusy(true);
    const res = await fetch(`/api/companies/${companyId}/relatorio-link`, { method: "DELETE" });
    setBusy(false);
    if (res.ok) { setToken(null); setOpen(false); setMsg(null); }
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={gerarECopiar}
        disabled={busy}
        className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-sm font-medium hover:bg-emerald-500/20 transition-colors disabled:opacity-60"
        title="Copiar o link do relatório mensal pra mandar ao cliente"
      >
        📋 {token ? "Copiar link do relatório" : "Gerar link do relatório"}
      </button>
      {open && url && (
        <div className="absolute right-0 z-30 mt-2 w-80 rounded-xl border border-[#1e2d45] bg-[#0f1729] p-3 text-sm shadow-xl">
          <p className="text-slate-300 mb-1">{msg ?? "Link do relatório"}</p>
          <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="w-full rounded-md bg-[#0b1220] border border-[#1e2d45] px-2 py-1.5 text-xs text-slate-200" />
          <p className="text-slate-500 text-xs mt-2">Sem login. Mostra as tarefas, os chamados e o que espera o cliente, mês a mês.</p>
          <div className="flex gap-3 mt-2 text-xs">
            <a href={url} target="_blank" rel="noopener noreferrer" className="text-indigo-300 hover:underline">Abrir</a>
            <button type="button" onClick={revogar} className="text-red-400 hover:underline">Revogar link</button>
            <button type="button" onClick={() => setOpen(false)} className="ml-auto text-slate-400 hover:underline">Fechar</button>
          </div>
        </div>
      )}
      {!open && msg && msg !== "Link copiado" && <p className="text-red-400 text-xs mt-1">{msg}</p>}
    </div>
  );
}
