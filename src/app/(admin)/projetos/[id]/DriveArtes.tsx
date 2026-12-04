"use client";

import { useEffect, useMemo, useState } from "react";
import { X, RefreshCw, ExternalLink, FolderOpen } from "lucide-react";

/**
 * "📁 Drive" da etapa: liga a pasta das artes e traz cada post pra tarefa
 * certa. A tarefa vem sugerida (ID no nome do arquivo → nome igual → nome
 * parecido); o que não bateu a equipe escolhe aqui.
 */

type FileRow = { id: string; name: string; mimeType: string; size: number | null; modifiedTime: string; state: "new" | "imported" | "changed"; thumb: string | null };
type Post = { key: string; name: string; folder: boolean; match: { taskId: string; by: "id" | "nome" | "parecido" | "trazido" } | null; files: FileRow[] };
type TaskOpt = { id: string; title: string; code: string; done: boolean };
type Data = {
  enabled: boolean; serviceEmail: string | null;
  folder: { id: string; name: string | null; url: string } | null;
  posts: Post[]; tasks: TaskOpt[]; error?: string;
};

const BY_LABEL: Record<string, string> = { id: "pelo ID", nome: "pelo nome", parecido: "nome parecido", trazido: "já trazido" };

export default function DriveArtes({ projectId, stepId, stepName, onClose, onDone }: {
  projectId: string; stepId: string; stepName: string; onClose: () => void; onDone: () => void;
}) {
  const base = `/api/projetos/${projectId}/servicos/${stepId}/drive`;
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [trocar, setTrocar] = useState(false);
  // Por post: tarefa escolhida e se vai ser trazido.
  const [pick, setPick] = useState<Record<string, string>>({});
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function fetchData(fresh: boolean) {
    const res = await fetch(`${base}${fresh ? "?fresh=1" : ""}`).catch(() => null);
    const d = res ? await res.json().catch(() => null) : null;
    return { ok: !!res?.ok, d };
  }

  async function load(fresh = false) {
    setLoading(true);
    setErr(null);
    apply(await fetchData(fresh));
  }

  function apply({ ok, d }: { ok: boolean; d: (Data & { error?: string }) | null }) {
    setLoading(false);
    if (!ok || !d) { setErr(d?.error ?? "Não consegui abrir."); return; }
    setData(d);
    const p: Record<string, string> = {};
    const o: Record<string, boolean> = {};
    for (const post of d.posts as Post[]) {
      p[post.key] = post.match?.taskId ?? "";
      // Já marcado: tem tarefa e tem algo novo/alterado pra trazer.
      o[post.key] = !!post.match && post.files.some((f) => f.state !== "imported");
    }
    setPick(p);
    setOn(o);
  }

  useEffect(() => {
    let alive = true;
    void fetchData(false).then((r) => { if (alive) apply(r); });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveFolder(folderUrl: string) {
    setSaving(true);
    setErr(null);
    const res = await fetch(base, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folderUrl }) }).catch(() => null);
    const d = res ? await res.json().catch(() => null) : null;
    setSaving(false);
    if (!res?.ok) { setErr(d?.error ?? "Não salvou."); return; }
    setUrl("");
    setTrocar(false);
    await load(true);
  }

  const escolhidos = useMemo(() => (data?.posts ?? []).filter((p) => on[p.key] && pick[p.key]), [data, on, pick]);
  const nArquivos = escolhidos.reduce((n, p) => n + p.files.filter((f) => f.state !== "imported").length, 0);

  async function trazer() {
    if (!escolhidos.length) return;
    setImporting(true);
    setResult(null);
    setErr(null);
    const byTask = new Map<string, string[]>();
    for (const p of escolhidos) {
      const ids = p.files.filter((f) => f.state !== "imported").map((f) => f.id);
      if (ids.length) byTask.set(pick[p.key], [...(byTask.get(pick[p.key]) ?? []), ...ids]);
    }
    const items = [...byTask].map(([taskId, fileIds]) => ({ taskId, fileIds }));
    const res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }) }).catch(() => null);
    const d = res ? await res.json().catch(() => null) : null;
    setImporting(false);
    if (!res?.ok) { setErr(d?.error ?? "Não consegui trazer."); return; }
    const partes = [
      d.imported ? `${d.imported} arte${d.imported > 1 ? "s" : ""} nova${d.imported > 1 ? "s" : ""}` : "",
      d.versions ? `${d.versions} versão${d.versions > 1 ? "ões" : ""} nova${d.versions > 1 ? "s" : ""}` : "",
    ].filter(Boolean);
    setResult(`${partes.length ? `✓ Trazido: ${partes.join(" e ")}.` : "Nada novo pra trazer."}${d.errors?.length ? ` Falhou: ${d.errors.join("; ")}` : ""}`);
    onDone();
    await load(true);
  }

  const taskTitle = (id: string) => data?.tasks.find((t) => t.id === id)?.title ?? "";

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center p-4 overflow-y-auto" onClick={onClose}>
      <div className="w-full max-w-3xl bg-[#0f1729] border border-[#1e2d45] rounded-xl shadow-2xl my-8" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 px-5 py-3.5 border-b border-[#1e2d45]">
          <FolderOpen className="w-5 h-5 text-sky-400 flex-none" />
          <div className="min-w-0 flex-1">
            <p className="text-white text-sm font-semibold">Artes do Google Drive</p>
            <p className="text-slate-500 text-[11px] truncate">{stepName}</p>
          </div>
          {data?.folder && (
            <button onClick={() => load(true)} disabled={loading} className="text-slate-500 hover:text-white disabled:opacity-40" title="Ler a pasta de novo">
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          )}
          <button onClick={onClose} className="text-slate-500 hover:text-white" aria-label="Fechar"><X className="w-5 h-5" /></button>
        </div>

        <div className="px-5 py-4 space-y-4">
          {loading && !data && <p className="text-slate-500 text-sm">Abrindo…</p>}

          {data && !data.enabled && (
            <p className="text-amber-300 text-sm">O Google Drive ainda não está ligado no servidor do GoHub.</p>
          )}

          {data?.enabled && (!data.folder || trocar) && (
            <div className="space-y-2">
              <p className="text-slate-300 text-sm">Cole o link da pasta onde ficam as artes desta etapa (ex.: a pasta do mês do cliente).</p>
              <div className="flex gap-2">
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://drive.google.com/drive/folders/…"
                  className="flex-1 bg-[#0a0f1a] border border-[#1e2d45] rounded-md px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-indigo-500"
                  onKeyDown={(e) => { if (e.key === "Enter" && url.trim()) void saveFolder(url); }}
                />
                <button
                  onClick={() => saveFolder(url)}
                  disabled={saving || !url.trim()}
                  className="px-3 py-2 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium disabled:opacity-40"
                >
                  {saving ? "Ligando…" : "Ligar pasta"}
                </button>
                {trocar && <button onClick={() => setTrocar(false)} className="px-2 text-slate-400 hover:text-white text-sm">Cancelar</button>}
              </div>
              {data.serviceEmail && (
                <p className="text-slate-500 text-[11px]">
                  A pasta precisa estar compartilhada no Drive com <span className="text-slate-300 select-all">{data.serviceEmail}</span>.
                </p>
              )}
            </div>
          )}

          {data?.folder && !trocar && (
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="text-slate-500">Pasta:</span>
              <a href={data.folder.url} target="_blank" rel="noreferrer" className="text-sky-300 hover:text-sky-200 inline-flex items-center gap-1 font-medium">
                📁 {data.folder.name ?? "pasta do Drive"} <ExternalLink className="w-3 h-3" />
              </a>
              <button onClick={() => setTrocar(true)} className="text-slate-500 hover:text-white">trocar</button>
              <button onClick={() => { if (confirm("Desligar a pasta desta etapa? As artes já trazidas continuam nas tarefas.")) void saveFolder(""); }} className="text-slate-500 hover:text-rose-300">desligar</button>
            </div>
          )}

          {err && <p className="text-rose-300 text-sm">{err}</p>}
          {data?.error && <p className="text-rose-300 text-sm">{data.error}</p>}
          {result && <p className="text-emerald-300 text-sm">{result}</p>}

          {data?.folder && !trocar && !data.error && (
            data.posts.length === 0 ? (
              <p className="text-slate-500 text-sm">{loading ? "Lendo a pasta…" : "Nenhuma imagem, vídeo ou PDF nessa pasta."}</p>
            ) : (
              <>
                <p className="text-slate-500 text-[11px] leading-relaxed">
                  Cada linha é um post: arquivos com o mesmo nome e número no fim (“Reforma - 1”, “Reforma - 2”) viram um carrossel, e uma subpasta também vira um post.
                  A tarefa é sugerida pelo <b className="text-slate-400">ID</b> no nome do arquivo ou pelo <b className="text-slate-400">nome</b> igual ao da tarefa.
                </p>
                <ul className="divide-y divide-[#1e2d45] border border-[#1e2d45] rounded-lg">
                  {data.posts.map((p) => {
                    const novos = p.files.filter((f) => f.state === "new").length;
                    const alterados = p.files.filter((f) => f.state === "changed").length;
                    const tudoTrazido = novos === 0 && alterados === 0;
                    return (
                      <li key={p.key} className={`flex items-center gap-3 px-3 py-2.5 ${tudoTrazido ? "opacity-60" : ""}`}>
                        <input
                          type="checkbox"
                          checked={!!on[p.key]}
                          disabled={tudoTrazido}
                          onChange={(e) => setOn((s) => ({ ...s, [p.key]: e.target.checked }))}
                          className="accent-indigo-500 w-4 h-4 flex-none"
                          aria-label={`Trazer ${p.name}`}
                        />
                        <div className="flex -space-x-3 flex-none">
                          {p.files.slice(0, 3).map((f) => (
                            f.thumb ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img key={f.id} src={f.thumb} alt="" loading="lazy" className="w-12 h-12 rounded-md object-cover border-2 border-[#0f1729] bg-[#0a0f1a]" />
                            ) : (
                              <div key={f.id} className="w-12 h-12 rounded-md border-2 border-[#0f1729] bg-[#0a0f1a] flex items-center justify-center text-[10px] text-slate-500">
                                {f.mimeType.startsWith("video/") ? "vídeo" : f.mimeType === "application/pdf" ? "PDF" : "arq."}
                              </div>
                            )
                          ))}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-white text-[13px] font-medium truncate" title={p.files.map((f) => f.name).join("\n")}>
                            {p.folder ? "📁 " : ""}{p.name}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {p.files.length > 1 ? `carrossel · ${p.files.length} arquivos` : "1 arquivo"}
                            {novos > 0 && !tudoTrazido && p.files.some((f) => f.state !== "new") && <span className="text-sky-300"> · {novos} novo{novos > 1 ? "s" : ""}</span>}
                            {alterados > 0 && <span className="text-amber-300"> · {alterados} versão{alterados > 1 ? "ões" : ""} nova{alterados > 1 ? "s" : ""} no Drive</span>}
                            {tudoTrazido && <span className="text-emerald-300"> · ✓ já está na tarefa</span>}
                          </p>
                        </div>
                        <div className="flex flex-col items-end gap-0.5 flex-none w-56">
                          <select
                            value={pick[p.key] ?? ""}
                            disabled={tudoTrazido || p.match?.by === "trazido"}
                            onChange={(e) => { const v = e.target.value; setPick((s) => ({ ...s, [p.key]: v })); setOn((s) => ({ ...s, [p.key]: !!v })); }}
                            className={`w-full bg-[#0a0f1a] border rounded px-2 py-1 text-[12px] focus:outline-none focus:border-indigo-500 ${pick[p.key] ? "border-[#1e2d45] text-slate-200" : "border-amber-500/40 text-amber-200"}`}
                          >
                            <option value="">Escolha a tarefa…</option>
                            {data.tasks.map((t) => (
                              <option key={t.id} value={t.id}>{t.done ? "✓ " : ""}{t.title} · {t.code}</option>
                            ))}
                          </select>
                          {p.match && pick[p.key] === p.match.taskId && (
                            <span className="text-[10px] text-slate-500">{BY_LABEL[p.match.by]}{p.match.by === "trazido" ? `: ${taskTitle(p.match.taskId)}` : ""}</span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[11px] text-slate-500">
                    As artes são copiadas pra tarefa (como anexo). Se mudarem no Drive depois, aparecem aqui como versão nova.
                  </p>
                  <button
                    onClick={trazer}
                    disabled={importing || nArquivos === 0}
                    className="flex-none px-4 py-2 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold disabled:opacity-40"
                  >
                    {importing ? "Trazendo…" : nArquivos ? `Trazer ${escolhidos.length} post${escolhidos.length > 1 ? "s" : ""} (${nArquivos} arquivo${nArquivos > 1 ? "s" : ""})` : "Trazer"}
                  </button>
                </div>
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
}
