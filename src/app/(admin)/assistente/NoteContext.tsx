"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, CircleCheck, Copy, ExternalLink, Loader2, RefreshCw, RotateCcw, Search, Sparkles, X } from "lucide-react";

/**
 * "O que encontrei" — o que o assistente pesquisou sozinho sobre o item do
 * bloquinho. Fica SEPARADO do texto do usuário. Nada aqui executa sem clique:
 * proposta tem botão de aprovar; mensagem é só copiar.
 */

export interface CtxFact { texto: string; fonte: string; data: string | null; link: string | null }
export interface CtxBlock {
  at: string;
  assunto: string | null;
  situacao: CtxFact[];
  opcoes: { rotulo: string; tipo: string | null; link: string | null }[];
  links: { rotulo: string; url: string }[];
  proximoPasso: string | null;
  proposta: { tipo: "TAREFA" | "EMAIL" | "MENSAGEM"; titulo: string; texto: string; para: string | null; suggestionId: string | null } | null;
  matriz: { important: boolean; urgent: boolean; motivo: string | null } | null;
  tarefa: { id: string; titulo: string; link: string; vinculada: boolean } | null;
  /** Prova de que o item foi resolvido (reavaliação por evento). */
  resolucao?: { texto: string; fonte: string; dataISO: string; tipo: string; rejeitada?: boolean } | null;
}
export interface CtxNote {
  id: string; kind: string; source?: string; done: boolean; archivedAt?: string | null; createdAt: string;
  ctxStatus?: string | null; ctxSeal?: string | null; ctxBlock?: CtxBlock | null; ctxAt?: string | null;
  matrixByUser?: boolean; important?: boolean; urgent?: boolean;
  /** Estado da proposta guardada (aprovada, dispensada…), vindo da API. */
  ctxProposal?: { status: string; result: string | null } | null;
}

const USER_SOURCES = ["APP", "WHATSAPP", "IPHONE", "CLAUDE"];
const QUEUE_WINDOW_MS = 5 * 60_000;

/** O item está sendo (ou prestes a ser) pesquisado? */
export function isResearching(n: CtxNote, contextOn: boolean): boolean {
  if (n.done || n.archivedAt) return false;
  if (n.ctxStatus === "RUNNING") return !n.ctxAt || Date.now() - new Date(n.ctxAt).getTime() < QUEUE_WINDOW_MS;
  return contextOn && !n.ctxStatus && n.kind !== "IDEA" && USER_SOURCES.includes(n.source ?? "") && Date.now() - new Date(n.createdAt).getTime() < QUEUE_WINDOW_MS;
}

/** Selo discreto na linha do item. */
export function ContextSeal({ note, contextOn }: { note: CtxNote; contextOn: boolean }) {
  if (isResearching(note, contextOn)) return <span title="O assistente está pesquisando o que o GoHub já sabe sobre isso" className="flex-shrink-0 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-sky-500/10 border border-sky-500/25 text-sky-300 inline-flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> pesquisando</span>;
  if (note.ctxStatus !== "DONE") return null;
  if (note.ctxSeal === "LIKELY_RESOLVED" && !note.done) return <span title="Achei um sinal de que isso já foi resolvido: abra pra confirmar" className="flex-shrink-0 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 inline-flex items-center gap-1"><CircleCheck className="w-3 h-3" /> parece resolvido</span>;
  if (note.ctxSeal === "AUTO_RESOLVED" && note.done) return <span title="O assistente achou a prova e concluiu o item" className="flex-shrink-0 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 inline-flex items-center gap-1"><CircleCheck className="w-3 h-3" /> resolvido sozinho</span>;
  if (note.done) return null;
  if (note.ctxSeal === "CONTEXT") return <span title="O assistente já pesquisou: abra pra ver o que encontrou" className="flex-shrink-0 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-sky-500/10 border border-sky-500/25 text-sky-300 inline-flex items-center gap-1"><Sparkles className="w-3 h-3" /> com contexto</span>;
  if (note.ctxSeal === "OPTIONS") return <span title="Achei mais de uma possibilidade: abra pra escolher" className="flex-shrink-0 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-300 inline-flex items-center gap-1"><Sparkles className="w-3 h-3" /> qual deles?</span>;
  return null;
}

const quadName = (important: boolean, urgent: boolean) => (important && urgent ? "Fazer" : important ? "Agendar" : urgent ? "Delegar" : "Eliminar");
const when = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const A = "text-sky-300 hover:text-sky-200 inline-flex items-center gap-0.5";

export default function NoteContext({ note, contextOn, onChanged, onApplyMatrix }: {
  note: CtxNote; contextOn: boolean;
  /** Recarrega os itens (algo mudou no servidor). */
  onChanged: () => void;
  onApplyMatrix: (m: { important: boolean; urgent: boolean }) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const b = note.ctxStatus === "DONE" ? note.ctxBlock ?? null : null;
  const researching = busy === "search" || isResearching(note, contextOn);
  const closed = note.done || !!note.archivedAt;

  async function call(key: string, url: string, body?: unknown): Promise<boolean> {
    if (busy) return false;
    setBusy(key); setMsg(null);
    try {
      const r = await fetch(url, { method: body === undefined ? "POST" : (body as { _method?: string })._method ?? "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setMsg({ ok: false, text: j.error ?? "Não consegui." });
      else if (j.message) setMsg({ ok: true, text: j.message });
      onChanged();
      return r.ok;
    } catch { setMsg({ ok: false, text: "Erro de conexão." }); return false; } finally { setBusy(null); }
  }
  const search = () => call("search", `/api/assistente/notas/${note.id}/contexto`);
  const resolveProposal = (action: "approve" | "dismiss") => b?.proposta?.suggestionId && call(action, `/api/assistente/sugestoes/${b.proposta.suggestionId}`, { action });
  const answer = (action: "confirm" | "reject") => call(action === "confirm" ? "res-yes" : "res-no", `/api/assistente/notas/${note.id}/resolucao`, { action });
  const unlink = () => call("unlink", `/api/assistente/notas/${note.id}`, { _method: "PATCH", unlinkTasks: true });

  // Sem bloco: só o convite pra pesquisar (quando a função está ligada).
  if (!b) {
    if (!contextOn || closed) return null;
    return (
      <div className="flex items-center gap-2 text-[10px] text-slate-500">
        {researching
          ? <span className="inline-flex items-center gap-1 text-sky-300"><Loader2 className="w-3 h-3 animate-spin" /> Pesquisando o que o GoHub já sabe sobre isso…</span>
          : <button onClick={search} className="px-2 py-0.5 rounded-full bg-sky-500/10 border border-sky-500/25 text-sky-300 hover:text-white inline-flex items-center gap-1"><Search className="w-3 h-3" /> Pesquisar contexto</button>}
        {note.ctxStatus === "FAILED" && !researching && <span>A última pesquisa não deu certo.</span>}
        {msg && !msg.ok && <span className="text-red-300">{msg.text}</span>}
      </div>
    );
  }

  const p = b.proposta;
  const pStatus = note.ctxProposal?.status ?? (p?.suggestionId ? "PENDING" : null);
  const empty = !b.situacao.length && !b.opcoes.length && !b.links.length && !b.proximoPasso && !p;

  return (
    <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 px-3 py-2 space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-[10px] uppercase tracking-wide text-sky-300/90 inline-flex items-center gap-1"><Sparkles className="w-3 h-3" /> O que encontrei</span>
        {b.assunto && <span className="text-[10px] text-slate-400 truncate">{b.assunto}</span>}
        <span className="flex-1" />
        <span className="text-[10px] text-slate-500">{when(b.at)}</span>
        {!closed && contextOn && <button onClick={search} disabled={!!busy} title="Pesquisar de novo" className="text-slate-500 hover:text-sky-200 disabled:opacity-50">{researching ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}</button>}
      </div>

      {b.resolucao && !b.resolucao.rejeitada && note.ctxSeal === "LIKELY_RESOLVED" && !closed && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 space-y-1.5">
          <div className="text-xs text-emerald-100"><span className="text-[10px] uppercase tracking-wide text-emerald-400/90 mr-1">Parece resolvido</span>{b.resolucao.texto}<span className="text-[10px] text-emerald-300/70"> — {b.resolucao.fonte}, {when(b.resolucao.dataISO)}</span></div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button onClick={() => answer("confirm")} disabled={!!busy} className="text-[10px] px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1 disabled:opacity-50">{busy === "res-yes" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} Sim, concluir</button>
            <button onClick={() => answer("reject")} disabled={!!busy} className="text-[10px] px-2 py-1 rounded-lg bg-[#1a2535] text-slate-300 hover:text-white inline-flex items-center gap-1 disabled:opacity-50"><X className="w-3 h-3" /> Ainda não</button>
          </div>
        </div>
      )}
      {b.resolucao && note.done && (note.ctxSeal === "AUTO_RESOLVED" || note.ctxSeal === "CONFIRMED_RESOLVED") && (
        <div className="text-[10px] text-emerald-300 inline-flex items-center gap-1"><CircleCheck className="w-3 h-3" /> {note.ctxSeal === "AUTO_RESOLVED" ? "Concluído sozinho pelo assistente, com a prova abaixo." : "Concluído com a sua confirmação."}</div>
      )}

      {empty && !b.resolucao && <div className="text-xs text-slate-400">Não achei nada no GoHub sobre esse assunto.</div>}

      {b.opcoes.length >= 2 && (
        <div className="space-y-1">
          <div className="text-xs text-amber-200">Achei mais de uma possibilidade e não escolhi por você:</div>
          <ul className="space-y-0.5">
            {b.opcoes.map((o, i) => (
              <li key={i} className="text-xs text-slate-200 flex items-start gap-1.5">
                <span className="text-slate-500">•</span>
                <span className="min-w-0">{o.rotulo}{o.tipo ? <span className="text-slate-500"> · {o.tipo}</span> : null} {o.link && <a href={o.link} target="_blank" rel="noreferrer" className={A}>abrir <ExternalLink className="w-3 h-3" /></a>}</span>
              </li>
            ))}
          </ul>
          <div className="text-[10px] text-slate-500">Escreva no item qual é e eu pesquiso de novo.</div>
        </div>
      )}

      {b.situacao.length > 0 && (
        <ul className="space-y-1">
          {b.situacao.map((f, i) => (
            <li key={i} className="text-xs text-slate-200">
              {f.texto}
              <span className="text-[10px] text-slate-500"> — {f.fonte}{f.data ? `, ${f.data}` : ""}</span>
              {f.link && <> <a href={f.link} target="_blank" rel="noreferrer" className={`${A} text-[10px]`}>abrir <ExternalLink className="w-3 h-3" /></a></>}
            </li>
          ))}
        </ul>
      )}

      {b.links.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {b.links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="text-[10px] px-2 py-0.5 rounded-full bg-[#0f1623] border border-[#253449] text-sky-300 hover:text-white inline-flex items-center gap-1">{l.rotulo} <ExternalLink className="w-3 h-3" /></a>)}
        </div>
      )}

      {b.tarefa && (
        <div className="text-[10px] text-slate-400 flex flex-wrap items-center gap-1.5">
          <span>{b.tarefa.vinculada && !closed ? "Vinculei à tarefa" : "Tarefa relacionada:"}</span>
          <a href={b.tarefa.link} target="_blank" rel="noreferrer" className={A}>{b.tarefa.titulo} <ExternalLink className="w-3 h-3" /></a>
          {b.tarefa.vinculada && !closed && <><span>— o item se conclui quando ela for concluída.</span><button onClick={unlink} disabled={!!busy} className="underline hover:text-white disabled:opacity-50">desvincular</button></>}
        </div>
      )}

      {b.proximoPasso && <div className="text-xs text-slate-200"><span className="text-[10px] uppercase tracking-wide text-slate-500 mr-1">Próximo passo</span>{b.proximoPasso}</div>}

      {p && (
        <div className="rounded-lg border border-[#253449] bg-[#0f1623] px-2.5 py-2 space-y-1.5">
          <div className="text-[10px] text-slate-400">
            <span className="uppercase tracking-wide text-slate-500 mr-1">Proposta</span>
            {p.tipo === "MENSAGEM" ? "Rascunho de mensagem" : p.tipo === "EMAIL" ? "Rascunho de email" : "Tarefa de projeto"}{p.para ? ` · ${p.para}` : ""}
          </div>
          <div className="text-xs text-slate-200">{p.titulo}</div>
          <div className="text-xs text-slate-300 whitespace-pre-wrap break-words border-l-2 border-[#253449] pl-2">{p.texto}</div>
          <div className="flex flex-wrap items-center gap-1.5">
            {p.tipo !== "TAREFA" && <button onClick={() => { void navigator.clipboard?.writeText(p.texto); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="text-[10px] px-2 py-1 rounded-lg bg-[#1a2535] text-slate-300 hover:text-white inline-flex items-center gap-1"><Copy className="w-3 h-3" /> {copied ? "Copiado" : "Copiar texto"}</button>}
            {p.suggestionId && pStatus === "PENDING" && !closed && (
              <>
                <button onClick={() => resolveProposal("approve")} disabled={!!busy} className="text-[10px] px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1 disabled:opacity-50">{busy === "approve" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} {p.tipo === "EMAIL" ? "Aprovar: deixar nos rascunhos" : "Aprovar: criar a tarefa"}</button>
                <button onClick={() => resolveProposal("dismiss")} disabled={!!busy} className="text-[10px] px-2 py-1 rounded-lg bg-[#1a2535] text-slate-400 hover:text-white inline-flex items-center gap-1 disabled:opacity-50"><X className="w-3 h-3" /> Dispensar</button>
              </>
            )}
            {pStatus === "APPROVED" && <span className="text-[10px] text-emerald-300 inline-flex items-center gap-1"><Check className="w-3 h-3" /> Aprovada{note.ctxProposal?.result ? ` — ${note.ctxProposal.result.slice(0, 140)}` : ""}</span>}
            {pStatus === "DISMISSED" && <span className="text-[10px] text-slate-500">Dispensada.</span>}
            {pStatus === "FAILED" && <span className="text-[10px] text-red-300">Não deu certo{note.ctxProposal?.result ? `: ${note.ctxProposal.result.slice(0, 140)}` : "."}</span>}
            <span className="text-[10px] text-slate-500">{p.tipo === "TAREFA" ? "Só cria se você aprovar." : "Nada é enviado: é só rascunho."}</span>
          </div>
        </div>
      )}

      {b.matriz && !note.matrixByUser && !closed && (b.matriz.important !== (note.important ?? true) || b.matriz.urgent !== (note.urgent ?? false)) && (
        <div className="text-[10px] text-slate-400 flex flex-wrap items-center gap-1.5">
          <span>Sugestão de quadrante: <span className="text-slate-200">{quadName(b.matriz.important, b.matriz.urgent)}</span>{b.matriz.motivo ? ` — ${b.matriz.motivo}` : ""}</span>
          <button onClick={() => onApplyMatrix({ important: b.matriz!.important, urgent: b.matriz!.urgent })} className="px-2 py-0.5 rounded-full bg-[#1a2535] border border-[#253449] text-slate-200 hover:text-white">aplicar</button>
        </div>
      )}

      {msg && <div className={`text-[10px] ${msg.ok ? "text-emerald-300" : "text-red-300"}`}>{msg.text}</div>}
    </div>
  );
}

/**
 * "Resolvidos hoje": o que saiu do bloquinho sem o usuário concluir na mão
 * (prova achada pelo assistente ou tarefa de projeto concluída), com a prova
 * de cada um e a opção de reabrir. Some quando não há nenhum.
 */
type Resolved = { id: string; title: string; doneAt: string | null; proof: string | null; how: "sozinho" | "confirmado" | "tarefa" };
const HOW: Record<Resolved["how"], string> = { sozinho: "resolvido sozinho", confirmado: "você confirmou", tarefa: "tarefa concluída" };

export function ResolvedToday({ refreshKey, onChanged }: { refreshKey: unknown; onChanged: () => void }) {
  const [items, setItems] = useState<Resolved[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => fetch("/api/assistente/notas/resolvidos")
    .then((r) => (r.ok ? r.json() : { items: [] }))
    .then((j: { items?: Resolved[] }) => setItems(j.items ?? []))
    .catch(() => {}), []);
  useEffect(() => { void load(); }, [load, refreshKey]);

  async function reopen(id: string) {
    if (busy) return;
    setBusy(id);
    try {
      await fetch(`/api/assistente/notas/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ done: false }) });
      await load();
      onChanged();
    } finally { setBusy(null); }
  }

  if (!items.length) return null;
  return (
    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-2 px-3 py-2 text-left">
        <CircleCheck className="w-3.5 h-3.5 text-emerald-400" />
        <span className="text-xs text-emerald-200">Resolvidos hoje</span>
        <span className="text-[10px] px-1.5 rounded-full bg-emerald-500/15 text-emerald-300">{items.length}</span>
        <span className="flex-1" />
        <span className="text-[10px] text-slate-500">{open ? "fechar" : "ver a prova de cada um"}</span>
      </button>
      {open && (
        <ul className="px-3 pb-2.5 space-y-1.5">
          {items.map((it) => (
            <li key={it.id} className="flex items-start gap-2 text-xs">
              <div className="flex-1 min-w-0">
                <div className="text-slate-300 line-through decoration-slate-600">{it.title}</div>
                <div className="text-[10px] text-emerald-300/90 break-words">{it.proof ?? "Sem detalhe."} <span className="text-slate-500">· {HOW[it.how]}</span></div>
              </div>
              <button onClick={() => reopen(it.id)} disabled={!!busy} title="Não estava resolvido: volta pro bloquinho" className="flex-shrink-0 text-[10px] px-2 py-0.5 rounded-full bg-[#1a2535] border border-[#253449] text-slate-300 hover:text-white inline-flex items-center gap-1 disabled:opacity-50">{busy === it.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />} reabrir</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
