"use client";

import { useState } from "react";

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

// Mês que fechou (o que o envio automático manda no 1º dia útil).
function mesFechado() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const a = Number(p.find((x) => x.type === "year")!.value), m = Number(p.find((x) => x.type === "month")!.value);
  const [ano, mes] = m === 1 ? [a - 1, 12] : [a, m - 1];
  return { valor: `${ano}-${String(mes).padStart(2, "0")}`, nome: MESES[mes - 1] };
}

// Botão "Link do relatório" na tela do cliente: gera (se ainda não existe) o
// link público do relatório mensal, copia pra área de transferência e deixa
// abrir, revogar e ligar o envio mensal no grupo do WhatsApp. Mesmo padrão do link do painel do projeto.
export default function ReportLinkButton({ companyId, initialToken, initialSendGroup = false, groupCount = 0 }: {
  companyId: string; initialToken: string | null; initialSendGroup?: boolean; groupCount?: number;
}) {
  const [token, setToken] = useState(initialToken);
  const [sendGroup, setSendGroup] = useState(initialSendGroup);
  const [envio, setEnvio] = useState<string | null>(null);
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

  async function alternarEnvio(v: boolean) {
    setSendGroup(v);
    const res = await fetch(`/api/companies/${companyId}/relatorio-link`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sendGroup: v }),
    }).catch(() => null);
    if (!res?.ok) { setSendGroup(!v); setEnvio("Não foi possível salvar."); }
  }

  async function enviarAgora() {
    const m = mesFechado();
    if (!confirm(`Mandar agora no grupo do cliente o relatório de ${m.nome}?`)) return;
    setBusy(true); setEnvio(null);
    const res = await fetch(`/api/companies/${companyId}/relatorio-link/enviar`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mes: m.valor }),
    }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    setEnvio(res?.ok ? `Enviado no grupo (${m.nome}).` : (d?.error ?? "Não foi possível enviar."));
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
          <div className="mt-3 pt-3 border-t border-[#1e2d45] space-y-2">
            {groupCount > 0 ? (
              <>
                <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={sendGroup} onChange={(e) => alternarEnvio(e.target.checked)} className="mt-0.5 accent-emerald-500" />
                  <span>Mandar no grupo do WhatsApp todo 1º dia útil do mês, com o resumo do mês que fechou</span>
                </label>
                <button type="button" onClick={enviarAgora} disabled={busy} className="text-xs text-emerald-300 hover:underline disabled:opacity-50">
                  Enviar o relatório de {mesFechado().nome} agora
                </button>
              </>
            ) : (
              <p className="text-xs text-slate-500">Para mandar no grupo do WhatsApp, ligue o grupo do cliente num projeto dele (o mesmo das aprovações de peça).</p>
            )}
            {envio && <p className="text-xs text-slate-400">{envio}</p>}
          </div>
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
