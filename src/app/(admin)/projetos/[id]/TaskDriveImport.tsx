"use client";

import { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";

/**
 * Trazer do Google Drive direto na tarefa: cola o link de um arquivo ou de
 * uma pasta e as artes viram anexos (entram na peça do link de aprovação).
 * Arquivo alterado no Drive volta como VERSÃO NOVA ligada à anterior
 * (Antes/Agora pro cliente) — no "Buscar versões novas".
 */
export default function TaskDriveImport({ projectId, taskId, onImported, refreshKey = 0 }: {
  projectId: string; taskId: string; onImported: () => void; refreshKey?: number;
}) {
  const [info, setInfo] = useState<{ enabled: boolean; serviceEmail: string | null; linked: number } | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<null | "link" | "sync">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function load() {
    const res = await fetch(`/api/projetos/${projectId}/tasks/${taskId}/drive`).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (res?.ok) setInfo(d);
  }
  // eslint-disable-next-line react-hooks/set-state-in-effect, react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [projectId, taskId, refreshKey]);

  async function bring(kind: "link" | "sync") {
    if (kind === "link" && !url.trim()) return;
    setBusy(kind);
    setMsg(null);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${taskId}/drive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(kind === "link" ? { url: url.trim() } : {}),
    }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(null);
    if (!res?.ok) { setMsg({ ok: false, text: d?.error ?? "Falhou. Tente de novo." }); return; }
    const partes = [
      d.imported ? `${d.imported} arquivo${d.imported === 1 ? "" : "s"} trazido${d.imported === 1 ? "" : "s"}` : "",
      d.versions ? `${d.versions} versão${d.versions === 1 ? "" : "ões"} nova${d.versions === 1 ? "" : "s"}` : "",
      d.skipped ? `${d.skipped} já estava${d.skipped === 1 ? "" : "m"} igual${d.skipped === 1 ? "" : "is"}` : "",
      d.errors?.length ? `${d.errors.length} com erro (${d.errors.join("; ")})` : "",
    ].filter(Boolean);
    setMsg({ ok: !d.errors?.length, text: partes.length ? `${partes.join(" · ")}.` : "Nada novo." });
    if (kind === "link") setUrl("");
    await load();
    if (d.imported || d.versions) onImported();
  }

  if (!info) return null;
  if (!info.enabled) return null;

  return (
    <div className="bg-[#0a0f1a] border border-emerald-500/25 rounded-lg p-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">Trazer do Google Drive</span>
        {info.linked > 0 && (
          <button
            type="button"
            disabled={!!busy}
            onClick={() => void bring("sync")}
            className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50"
            title="Confere no Drive os arquivos que vieram de lá e traz os alterados como versão nova"
          >
            <RefreshCw className={`w-3 h-3 ${busy === "sync" ? "animate-spin" : ""}`} /> {busy === "sync" ? "Conferindo…" : `Buscar versões novas (${info.linked})`}
          </button>
        )}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => { e.preventDefault(); void bring("link"); }}
      >
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Cole o link do arquivo ou da pasta do Drive"
          className="flex-1 min-w-0 bg-[#080b12] border border-[#1e2d45] rounded-md px-2 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-500/60"
        />
        <button
          type="submit"
          disabled={!!busy || !url.trim()}
          className="inline-flex items-center gap-1 text-xs font-semibold px-3 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-50"
        >
          <Download className="w-3 h-3" /> {busy === "link" ? "Trazendo…" : "Trazer"}
        </button>
      </form>
      {msg && <div className={`text-[11px] mt-2 ${msg.ok ? "text-emerald-200" : "text-amber-300"}`}>{msg.text}</div>}
      <p className="text-[10px] text-slate-600 mt-2">
        Pasta traz todas as imagens, vídeos e PDFs. O GoHub guarda só uma prévia leve pra aprovar; baixar entrega o original do Drive. Alterou a arte no Drive? Substitua o arquivo lá e toque em
        “Buscar versões novas” — o cliente vê Antes/Agora. A pasta precisa estar dentro de Mídias Digitais
        {info.serviceEmail ? ` (ou compartilhada com ${info.serviceEmail})` : ""}.
      </p>
    </div>
  );
}
