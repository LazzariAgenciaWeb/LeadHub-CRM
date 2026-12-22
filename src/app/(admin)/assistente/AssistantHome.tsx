"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { capFila, FILA_MAX } from "@/lib/assistant-tools/fila-cap";
import { LinkedText, LinkActions, extractLinks } from "@/components/LinkedText";
import type { LucideIcon } from "lucide-react";
import SuggestionsCard from "./SuggestionsCard";
import NoteContext, { ContextSeal, ResolvedToday, isResearching, type CtxBlock } from "./NoteContext";
import { AlarmClock, Archive, ArchiveRestore, Banknote, Bot, CalendarDays, Check, CircleCheck, CircleDashed, CircleX, Ellipsis, ExternalLink, Filter, Flame, Forward, Hourglass, Lightbulb, MessageSquare, Mic, NotebookPen, Pencil, Plug, Plus, RefreshCw, Repeat, RotateCcw, Send, Smartphone, Square, SquareCheck, StickyNote, Trash2, TriangleAlert, Volume2, VolumeX, Wallet, X } from "lucide-react";

/* ── tipos espelhando as APIs ─────────────────────────────────────────────── */
interface ExecutedAction { tool: string; ok: boolean; message: string; link?: string }
interface ChatMsg { role: "user" | "assistant"; content: string; actions?: ExecutedAction[]; transcribed?: boolean; channel?: string }
/** Quando o chat fala a resposta: só se eu falei · sempre · nunca. */
type SpeakMode = "voice" | "always" | "off";
const SPEAK_MODE_KEY = "gohub_assistant_speak";
const SPEAK_MODE_LABEL: Record<SpeakMode, string> = { voice: "Voz: quando eu falar", always: "Voz: sempre", off: "Voz: desligada" };
interface Pending { id: string; summary: string }
type Quadrant = "fazer" | "agendar" | "delegar" | "eliminar";
interface FilaItem { id: string; kind: string; title: string; sub?: string; when?: string | null; overdue?: boolean; link?: string; quadrant?: Quadrant; noteId?: string; fromRoutine?: boolean; tag?: "Oportunidade" | "Lead"; conversationId?: string; leadId?: string; projectTaskId?: string }
interface Fila { esperandoPorMim: FilaItem[]; hoje: FilaItem[]; atrasadosAntigos: FilaItem[]; followUps: FilaItem[]; semProximaAcao: FilaItem[]; financeiro: FilaItem[]; bloquinho: FilaItem[]; entradaCount?: number; generatedAt: string }
interface CompanyUser { id: string; name: string }
const QUAD: Record<Quadrant, { Icon: LucideIcon; color: string; label: string; hint: string; cls: string }> = {
  fazer:    { Icon: Flame,        color: "text-red-400",    label: "Fazer",    hint: "importante e urgente",     cls: "bg-red-500/15 text-red-300 border-red-500/30" },
  agendar:  { Icon: CalendarDays, color: "text-indigo-400", label: "Agendar",  hint: "importante, sem urgência", cls: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30" },
  delegar:  { Icon: Forward,      color: "text-amber-400",  label: "Delegar",  hint: "urgente, não precisa ser você", cls: "bg-amber-500/15 text-amber-300 border-amber-500/30" },
  eliminar: { Icon: Trash2,       color: "text-slate-400",  label: "Eliminar", hint: "nem importante nem urgente", cls: "bg-slate-500/15 text-slate-400 border-slate-500/30" },
};
function QuadIcon({ q, className = "w-3.5 h-3.5" }: { q: Quadrant; className?: string }) {
  const { Icon, color, hint } = QUAD[q];
  return <span title={hint} className="inline-flex flex-shrink-0"><Icon className={`${className} ${color}`} strokeWidth={2.25} /></span>;
}
const QUAD_FLAGS: Record<Quadrant, { important: boolean; urgent: boolean }> = {
  fazer: { important: true, urgent: true }, agendar: { important: true, urgent: false },
  delegar: { important: false, urgent: true }, eliminar: { important: false, urgent: false },
};
const quadrantOf = (n: { important?: boolean; urgent?: boolean }): Quadrant => (n.important ?? true) ? ((n.urgent ?? false) ? "fazer" : "agendar") : ((n.urgent ?? false) ? "delegar" : "eliminar");
/** Onde o item está: num quadrante ou fora da matriz ("só anotado" — segue na lista). */
type Slot = Quadrant | "anotado";
const slotOf = (n: { important?: boolean; urgent?: boolean; inMatrix?: boolean }): Slot => (n.inMatrix === false ? "anotado" : quadrantOf(n));
const ANOTADO = { label: "Só anotado", hint: "fora da matriz: fica na lista, sem quadrante" };
function SlotIcon({ s, className = "w-3.5 h-3.5" }: { s: Slot; className?: string }) {
  if (s === "anotado") return <span title={ANOTADO.hint} className="inline-flex flex-shrink-0"><NotebookPen className={`${className} text-slate-400`} strokeWidth={2.25} /></span>;
  return <QuadIcon q={s} className={className} />;
}
const slotLabel = (s: Slot) => (s === "anotado" ? ANOTADO.label : QUAD[s].label);
/** Arrastar da lista pra matriz: o card carrega o id do item. */
// Tipos próprios no arrastar: o link dentro do item também é arrastável e
// mandava a URL como "id" (a matriz tentava salvar um item que não existe → "Falhou").
const DND_NOTE = "application/x-gohub-note";
const DND_PROJTASK = "application/x-gohub-projtask";
function dragNote(e: React.DragEvent, id: string) { e.dataTransfer.setData(DND_NOTE, id); e.dataTransfer.effectAllowed = "move"; }
function dragProjTask(e: React.DragEvent, id: string) { e.dataTransfer.setData(DND_PROJTASK, id); e.dataTransfer.effectAllowed = "move"; }
function plusDays(d: number, hour = 9): string { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(hour, 0, 0, 0); return x.toISOString(); }
interface NoteEvent { id: string; type: "CREATED" | "EDITED" | "DONE" | "REOPENED" | string; detail: string | null; source: string; createdAt: string }
interface Note { id: string; kind: string; title: string; body: string | null; dueAt: string | null; done: boolean; doneAt?: string | null; doneNote?: string | null; createdAt: string; tags: string[]; events?: NoteEvent[]; important?: boolean; urgent?: boolean; inMatrix?: boolean; archivedAt?: string | null; source?: string; projectTasks?: ProjectTaskRef[]; delegated?: Delegation | null; ctxStatus?: string | null; ctxSeal?: string | null; ctxBlock?: CtxBlock | null; ctxAt?: string | null; matrixByUser?: boolean; ctxProposal?: { status: string; result: string | null } | null }
/** Item delegado: chamado interno do responsável; fica em Delegar até o chamado fechar. */
interface Delegation { ticketId: string | null; link: string; to: string | null; at: string | null; status: string | null; task?: boolean }
const TICKET_STATUS: Record<string, string> = { OPEN: "aberto", IN_PROGRESS: "em andamento", RESOLVED: "resolvido", CLOSED: "fechado", TASK: "tarefa do projeto" };
/** Tarefa de projeto que o item acompanha: vira o botão "Abrir tarefa" e conclui o item quando fecha. */
interface ProjectTaskRef { id: string; title: string; link: string; done: boolean }

const EVENT_LABEL: Record<string, string> = { CREATED: "criado", EDITED: "editado", APPENDED: "acrescentado", DONE: "concluído", REOPENED: "reaberto", DELEGATED: "delegado" };
const SOURCE_LABEL: Record<string, string> = { APP: "no app", WHATSAPP: "pelo WhatsApp", MCP: "pelo Claude", WEBHOOK: "por rotina externa", IPHONE: "no iPhone", PROJETO: "pela tarefa do projeto", CHAMADO: "pelo chamado delegado" };

const KIND_ICON: Record<string, { Icon: LucideIcon; color: string }> = {
  IDEA: { Icon: Lightbulb, color: "text-amber-300" }, NOTE: { Icon: StickyNote, color: "text-sky-300" },
  REMINDER: { Icon: AlarmClock, color: "text-rose-300" }, TASK: { Icon: SquareCheck, color: "text-emerald-300" },
};
function KindIcon({ kind, className = "w-3.5 h-3.5" }: { kind: string; className?: string }) {
  const k = KIND_ICON[kind]; if (!k) return <span className="text-slate-500">•</span>;
  return <k.Icon className={`${className} ${k.color} flex-shrink-0`} strokeWidth={2.25} />;
}
/** Botão "Abrir tarefa" (nova aba). Com várias tarefas, compacto mostra só a contagem. */
function OpenTaskButton({ tasks, compact = false }: { tasks?: ProjectTaskRef[]; compact?: boolean }) {
  if (!tasks?.length) return null;
  const t = tasks[0];
  const cls = "inline-flex items-center gap-1 flex-shrink-0 rounded-md border border-indigo-500/35 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25 hover:text-white transition-colors";
  if (compact) return <a {...linkProps(t.link)} onClick={(e) => e.stopPropagation()} title={tasks.map((x) => x.title).join(" · ")} className={`${cls} text-[10px] px-1.5 py-0.5`}><ExternalLink className="w-3 h-3" />{tasks.length > 1 ? `${tasks.length} tarefas` : "Abrir tarefa"}</a>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {tasks.map((x) => (
        <a key={x.id} {...linkProps(x.link)} title={x.title} className={`${cls} text-[11px] px-2.5 py-1 max-w-full ${x.done ? "opacity-60" : ""}`}>
          <ExternalLink className="w-3.5 h-3.5" /><span className="truncate">{tasks.length > 1 ? x.title : "Abrir tarefa"}</span>{x.done && <Check className="w-3 h-3 text-emerald-300" />}
        </a>
      ))}
    </div>
  );
}
/** "→ Fulano": a quem foi delegado; abre o chamado (nova aba). */
function DelegatedChip({ d, compact = false }: { d?: Delegation | null; compact?: boolean }) {
  if (!d) return null;
  return (
    <a {...linkProps(d.link)} onClick={(e) => e.stopPropagation()} title={d.task ? `Delegado para ${d.to ?? "?"} · a tarefa do projeto é dele(a) — abrir tarefa` : `Delegado para ${d.to ?? "?"} · chamado ${TICKET_STATUS[d.status ?? ""] ?? ""} — abrir chamado`}
      className={`inline-flex items-center gap-1 flex-shrink-0 rounded-md border border-amber-500/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 hover:text-white transition-colors ${compact ? "text-[10px] px-1.5 py-0.5" : "text-[11px] px-2.5 py-1"}`}>
      <Forward className={compact ? "w-3 h-3" : "w-3.5 h-3.5"} /><span className="truncate max-w-[110px]">{(d.to ?? "delegado").split(" ")[0]}</span>
      {!compact && <span className="text-amber-300/70">· {TICKET_STATUS[d.status ?? ""] ?? "chamado"}</span>}
    </a>
  );
}
const Late = () => <TriangleAlert className="inline w-3 h-3 -mt-0.5 mr-0.5 text-red-400" strokeWidth={2.5} />;
const KIND_LABEL: Record<string, string> = { IDEA: "Ideia", NOTE: "Nota", REMINDER: "Lembrete", TASK: "Tarefa" };

/** Links pra fora do assistente (conversa, chamado, lead…) abrem em nova aba —
 *  assim o assistente fica aberto e não precisa voltar toda vez. */
function linkProps(link?: string | null): { href: string; target?: string; rel?: string } {
  if (!link) return { href: "#" };
  let href = link;
  try { if (/^https?:/.test(link)) { const u = new URL(link); href = u.pathname + u.search + u.hash; } } catch {}
  return href.startsWith("/assistente") ? { href } : { href, target: "_blank", rel: "noopener" };
}

function fmtWhen(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** Render leve: quebra de linha + links clicáveis + **negrito**. */
function RichText({ text }: { text: string }) {
  // [texto](url) · URL solta · **negrito**
  const parts = text.split(/(\[[^\]]+\]\((?:https?:\/\/|\/)[^)\s]+\)|https?:\/\/[^\s)]+|\*\*[^*]+\*\*)/g);
  return (
    <span className="whitespace-pre-wrap break-words">
      {parts.map((p, i) => {
        const md = p.match(/^\[([^\]]+)\]\(((?:https?:\/\/|\/)[^)\s]+)\)$/);
        if (md) {
          let href = md[2]; try { if (/^https?:/.test(href)) { const u = new URL(href); href = u.pathname + u.search; } } catch {}
          return <a key={i} {...linkProps(href)} className="text-indigo-300 underline hover:text-indigo-200">{md[1]}</a>;
        }
        if (/^https?:\/\//.test(p)) {
          let href = p; try { const u = new URL(p); href = u.pathname + u.search; } catch {}
          return <a key={i} {...linkProps(href)} className="text-indigo-300 underline hover:text-indigo-200">{p.replace(/^https?:\/\/[^/]+/, "")}</a>;
        }
        if (/^\*\*[^*]+\*\*$/.test(p)) return <b key={i} className="text-white">{p.slice(2, -2)}</b>;
        return <span key={i}>{p}</span>;
      })}
    </span>
  );
}

export default function AssistantHome({ userName, whatsappLinked, aiConfigured, canConfigureAi, hasCompany, spend }: {
  userName: string; whatsappLinked: boolean; aiConfigured: boolean; canConfigureAi: boolean; hasCompany: boolean;
  spend?: { todayUSD: number; monthUSD: number; todayCalls: number; model: string | null } | null;
}) {
  const usd = (v: number) => `US$ ${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: v < 0.1 ? 4 : 2 })}`;
  const search = useSearchParams()!; // nunca nulo no App Router (o tipo vira nullable porque existe src/pages)
  const aba = search.get("aba");
  const [tab, setTab] = useState<"fila" | "bloquinho" | "entrada">(aba === "bloquinho" ? "bloquinho" : aba === "entrada" ? "entrada" : "fila");

  /* ── chat ── */
  const [history, setHistory] = useState<ChatMsg[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatErr, setChatErr] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  /* ── áudio ── */
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  /* ── voz (resposta falada) ── */
  // Lido já na criação: o chat (único lugar que mostra isso) só abre depois da hidratação.
  const [speakMode, setSpeakMode] = useState<SpeakMode>(() => {
    const saved = typeof window !== "undefined" ? window.localStorage.getItem(SPEAK_MODE_KEY) : null;
    return saved === "always" || saved === "off" ? saved : "voice";
  });
  const [speaking, setSpeaking] = useState<{ idx: number; state: "loading" | "playing" } | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const speakSeq = useRef(0);

  /* ── fila + bloquinho ── */
  const [fila, setFila] = useState<Fila | null>(null);
  const [filaLoading, setFilaLoading] = useState(true);
  const [notes, setNotes] = useState<Note[]>([]);
  const [noteInput, setNoteInput] = useState("");
  const [noteKind, setNoteKind] = useState<"TASK" | "IDEA" | "NOTE" | "REMINDER">("TASK");
  const [noteDue, setNoteDue] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [noteTags, setNoteTags] = useState("");
  const [openNote, setOpenNote] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [quadFilter, setQuadFilter] = useState<Slot | null>(null);
  const [kindFilter, setKindFilter] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [users, setUsers] = useState<CompanyUser[]>([]);
  const [triage, setTriage] = useState(false);
  const [noteMore, setNoteMore] = useState(false);
  const [showLater, setShowLater] = useState(false);
  /** Muda quando o chat executou algo: o cartão de sugestões recarrega. */
  const [suggKey, setSuggKey] = useState(0);

  const loadFila = useCallback(async () => {
    setFilaLoading(true);
    try { const r = await fetch("/api/assistente/fila"); if (r.ok) setFila(await r.json()); } finally { setFilaLoading(false); }
  }, []);
  const loadNotes = useCallback(async () => {
    const qs = new URLSearchParams();
    if (showDone) qs.set("done", "1");
    if (showArchived) qs.set("archived", "all");
    const r = await fetch(`/api/assistente/notas?${qs}`); if (r.ok) setNotes(await r.json());
  }, [showDone, showArchived]);
  useEffect(() => { loadNotes(); }, [loadNotes]);
  // Pesquisa de contexto ("O que encontrei"): ligada em Meu Perfil → Sugestões e rotinas.
  const [contextOn, setContextOn] = useState(false);
  useEffect(() => { fetch("/api/assistente/proativo").then((r) => (r.ok ? r.json() : null)).then((j) => setContextOn(!!j?.prefs?.context)).catch(() => {}); }, []);
  // Enquanto algum item estiver sendo pesquisado, recarrega sozinho até o resultado chegar.
  const anyResearching = notes.some((n) => isResearching(n, contextOn));
  useEffect(() => {
    if (!anyResearching) return;
    const t = setInterval(() => { void loadNotes(); }, 20_000);
    return () => clearInterval(t);
  }, [anyResearching, loadNotes]);
  // Itens com contexto podem mudar sozinhos (cliente respondeu, pagamento entrou): confere a cada 2 min.
  const anyWatched = contextOn && notes.some((n) => n.ctxStatus === "DONE" && !n.done);
  useEffect(() => {
    if (!anyWatched) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void loadNotes(); }, 120_000);
    return () => clearInterval(t);
  }, [anyWatched, loadNotes]);
  useEffect(() => { fetch("/api/assistente/usuarios").then(async (r) => { if (r.ok) setUsers(await r.json()); }).catch(() => {}); }, []);

  /** Ações rápidas de um item (lista, entrada, fila e triagem). */
  async function quick(id: string, op: "done" | "reopen" | "tomorrow" | "week" | "nodate" | "archive" | "unarchive" | "delete" | { set: Partial<{ important: boolean; urgent: boolean; inMatrix: boolean }> } | { delegate: string }) {
    let r: Response;
    if (op === "delete") { if (!confirm("Excluir este item?")) return; r = await fetch(`/api/assistente/notas/${id}`, { method: "DELETE" }); }
    else if (typeof op === "object" && "delegate" in op) r = await fetch(`/api/assistente/notas/${id}/delegar`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assigneeId: op.delegate }) });
    else {
      const patch = op === "done" ? { done: true } : op === "reopen" ? { done: false } : op === "tomorrow" ? { dueAt: plusDays(1) } : op === "week" ? { dueAt: plusDays(7) } : op === "nodate" ? { dueAt: null } : op === "archive" ? { archived: true } : op === "unarchive" ? { archived: false } : op.set;
      r = await fetch(`/api/assistente/notas/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    }
    if (r.ok) { loadNotes(); loadFila(); }
    else { const j = await r.json().catch(() => ({})); alert(j.error ?? "Falhou"); }
  }

  /** Fila: fecha a conversa (falso positivo: "ok", emoji…) sem abrir o WhatsApp. */
  async function finalizarConversa(it: FilaItem) {
    const r = await fetch(`/api/conversations/${it.conversationId ?? it.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "close" }) });
    if (r.ok) setFila((f) => f && { ...f, esperandoPorMim: f.esperandoPorMim.filter((x) => x.id !== it.id), financeiro: f.financeiro.filter((x) => x.id !== it.id) });
    else { const j = await r.json().catch(() => ({})); alert(j.error ?? "Não consegui finalizar"); }
  }
  /** Fila: exclui de vez o lead que nasceu de conversa e não é negócio. */
  async function excluirLead(it: FilaItem) {
    if (!confirm(`Excluir de vez "${it.title.replace(/^Retornar para /, "").replace(/ esfriando.*$/, "")}"? Não dá pra desfazer.`)) return;
    const r = await fetch(`/api/leads/${it.leadId ?? it.id}`, { method: "DELETE" });
    if (r.ok) setFila((f) => f && { ...f, followUps: f.followUps.filter((x) => x.id !== it.id) });
    else { const j = await r.json().catch(() => ({})); alert(j.error ?? "Não consegui excluir"); }
  }

  async function saveNote(id: string, patch: Partial<Pick<Note, "title" | "body" | "dueAt" | "kind" | "tags">>) {
    const r = await fetch(`/api/assistente/notas/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (r.ok) { loadNotes(); loadFila(); }
    return r.ok;
  }

  useEffect(() => {
    fetch("/api/assistente/chat").then(async (r) => {
      if (!r.ok) return;
      const j = await r.json();
      setHistory((j.history ?? []).map((t: any) => ({ role: t.role, content: t.content, channel: t.channel })));
      setPending(j.pending ?? null);
    });
    loadFila(); loadNotes();
  }, [loadFila, loadNotes]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [history, sending, chatOpen]);
  useEffect(() => { if (chatOpen) setTimeout(() => inputRef.current?.focus(), 50); }, [chatOpen]);
  // Ctrl/⌘ K abre o assistente; Esc fecha (menos durante a gravação)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setChatOpen(true); }
      else if (e.key === "Escape" && recRef.current?.state !== "recording") setChatOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => () => { audioRef.current?.pause(); }, []);

  function stopSpeaking() {
    speakSeq.current++;
    audioRef.current?.pause();
    audioRef.current = null;
    setSpeaking(null);
  }
  function cycleSpeakMode() {
    const next: SpeakMode = speakMode === "voice" ? "always" : speakMode === "always" ? "off" : "voice";
    setSpeakMode(next);
    localStorage.setItem(SPEAK_MODE_KEY, next);
    if (next === "off") stopSpeaking();
  }
  /** Fala a mensagem `idx`. Clicar de novo na mesma para. */
  async function speak(idx: number, text: string) {
    if (speaking?.idx === idx) { stopSpeaking(); return; }
    stopSpeaking();
    const seq = speakSeq.current;
    setSpeaking({ idx, state: "loading" });
    try {
      const res = await fetch("/api/assistente/falar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
      if (seq !== speakSeq.current) return;
      if (!res.ok) { setChatErr((await res.json().catch(() => ({}))).error ?? "Não consegui gerar o áudio."); setSpeaking(null); return; }
      const url = URL.createObjectURL(await res.blob());
      if (seq !== speakSeq.current) { URL.revokeObjectURL(url); return; }
      const audio = new Audio(url);
      audioRef.current = audio;
      const done = () => { URL.revokeObjectURL(url); if (seq === speakSeq.current) { audioRef.current = null; setSpeaking(null); } };
      audio.onended = done; audio.onerror = done;
      setSpeaking({ idx, state: "playing" });
      await audio.play();
    } catch {
      // Navegador bloqueou o autoplay ou a rede caiu: o botão de ouvir continua lá.
      if (seq === speakSeq.current) setSpeaking(null);
    }
  }

  async function send(text: string, transcribed = false) {
    const t = text.trim();
    if (!t || sending) return;
    setInput(""); setChatErr(null); setSending(true);
    stopSpeaking();
    const replyIdx = history.length + 1;
    setHistory((h) => [...h, { role: "user", content: t, transcribed }]);
    try {
      const res = await fetch("/api/assistente/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: t }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setChatErr(j.error ?? "Erro ao processar."); return; }
      setHistory((h) => [...h, { role: "assistant", content: j.reply, actions: j.actions }]);
      setPending(j.pending ?? null);
      if ((j.actions?.length ?? 0) > 0) { loadFila(); loadNotes(); setSuggKey((k) => k + 1); }
      if (j.reply && (speakMode === "always" || (speakMode === "voice" && transcribed))) void speak(replyIdx, j.reply);
    } catch { setChatErr("Erro de conexão."); }
    finally { setSending(false); inputRef.current?.focus(); }
  }

  async function resolvePending(op: "confirm" | "cancel") {
    setSending(true);
    try {
      const res = await fetch("/api/assistente/acoes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op }) });
      const j = await res.json().catch(() => ({}));
      setHistory((h) => [...h, { role: "assistant", content: j.ok ? j.message : `Erro: ${j.error ?? "falhou"}`, actions: j.ok && op === "confirm" ? [{ tool: "confirm", ok: true, message: j.message, link: j.link }] : undefined }]);
      setPending(null);
      if (op === "confirm") loadFila();
    } finally { setSending(false); }
  }

  async function toggleRecording() {
    if (recording) { recRef.current?.stop(); return; }
    stopSpeaking(); // senão o microfone grava a própria voz do assistente
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : "";
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size < 1000) return;
        setTranscribing(true);
        try {
          const fd = new FormData(); fd.append("file", blob, "audio.webm");
          const res = await fetch("/api/assistente/transcrever", { method: "POST", body: fd });
          const j = await res.json().catch(() => ({}));
          if (!res.ok || !j.text) { setChatErr(j.error ?? "Não consegui transcrever."); return; }
          await send(j.text, true);
        } finally { setTranscribing(false); }
      };
      rec.start();
      recRef.current = rec;
      setRecording(true);
    } catch { setChatErr("Microfone indisponível (permissão negada?)."); }
  }

  async function addNote() {
    const title = noteInput.trim(); if (!title) return;
    const body: any = { kind: noteKind, title, tags: noteTags };
    if (noteDue && (noteKind === "REMINDER" || noteKind === "TASK")) body.dueAt = new Date(noteDue).toISOString();
    const r = await fetch("/api/assistente/notas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) { setNoteInput(""); setNoteDue(""); setNoteTags(""); loadNotes(); loadFila(); }
  }
  async function toggleNote(n: Note, doneNote?: string) {
    await fetch(`/api/assistente/notas/${n.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ done: !n.done, ...(doneNote ? { doneNote } : {}) }) });
    loadNotes(); loadFila();
  }
  async function deleteNote(n: Note) {
    await fetch(`/api/assistente/notas/${n.id}`, { method: "DELETE" });
    loadNotes(); loadFila();
  }

  const firstName = userName.split(" ")[0];
  /** Clique num card da matriz: abre o item na lista da esquerda. */
  function openFromMatrix(n: Note) {
    setTab(isRoutine(n) ? "entrada" : "bloquinho");
    setQuadFilter(null); setKindFilter(null); setTagFilter(null);
    setOpenNote(n.id);
    setTimeout(() => document.getElementById(`note-${n.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 80);
  }
  const isRoutine = (n: Note) => n.source === "MCP" || n.source === "WEBHOOK";
  // Itens do bloquinho/entrada que estão na fila do dia (a matriz pinta de verde).
  const filaNoteIds = new Set(fila ? [...fila.esperandoPorMim, ...fila.hoje, ...fila.followUps, ...fila.semProximaAcao, ...fila.financeiro, ...fila.atrasadosAntigos].map((it) => it.noteId).filter((x): x is string => !!x) : []);
  const myNotes = notes.filter((n) => !isRoutine(n));
  const inboxNotes = notes.filter(isRoutine);
  const pool = tab === "entrada" ? inboxNotes : myNotes;
  const allTags = [...new Set(pool.flatMap((n) => n.tags ?? []))].sort();
  const visibleNotes = pool
    .filter((n) => !tagFilter || (n.tags ?? []).includes(tagFilter))
    .filter((n) => !quadFilter || slotOf(n) === quadFilter)
    .filter((n) => !kindFilter || n.kind === kindFilter);
  const totalFila = fila ? fila.esperandoPorMim.length + fila.hoje.length + fila.followUps.length + fila.semProximaAcao.length + fila.financeiro.length : 0;
  // Fila do dia: no máximo FILA_MAX itens; o resto fica em "depois" (ver fila-cap.ts).
  const capped = fila ? capFila({ esperandoPorMim: fila.esperandoPorMim, hoje: fila.hoje, followUps: fila.followUps }) : null;
  const filaCount = capped ? Math.min(FILA_MAX, fila!.esperandoPorMim.length + fila!.hoje.length + fila!.followUps.length) : null;
  const openCount = (arr: Note[]) => arr.filter((n) => !n.done && !n.archivedAt).length;

  return (
    <div className="min-h-screen bg-[#080b12] text-white p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-fuchsia-500/30 to-pink-500/30 border border-fuchsia-500/40 flex items-center justify-center"><Bot className="w-5 h-5 text-fuchsia-200" /></div>
          <div>
            <h1 className="text-lg font-bold">Assistente</h1>
            <p className="text-xs text-slate-500">Seu bloquinho, sua memória e suas mãos no GoHub. Fale ou escreva.</p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {whatsappLinked
            ? <span className="px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 inline-flex items-center gap-1"><Smartphone className="w-3.5 h-3.5" /> WhatsApp vinculado</span>
            : <Link href="/configuracoes?secao=meu-perfil" className="px-2.5 py-1 rounded-full bg-[#161f30] border border-[#1e2d45] text-slate-300 hover:text-white inline-flex items-center gap-1"><Smartphone className="w-3.5 h-3.5" /> Vincular grupo do WhatsApp →</Link>}
          <Link href="/configuracoes?secao=meu-perfil" className="px-2.5 py-1 rounded-full bg-[#161f30] border border-[#1e2d45] text-slate-300 hover:text-white inline-flex items-center gap-1"><Plug className="w-3.5 h-3.5" /> Claude (MCP)</Link>
          <Link href="/assistente/atendimento" className="px-2.5 py-1 rounded-full bg-[#161f30] border border-[#1e2d45] text-slate-400 hover:text-white">Análise de atendimento →</Link>
          {spend && (
            <Link href={canConfigureAi ? "/configuracoes?secao=integracoes-openai" : "#"} title={`Gasto estimado do assistente · ${spend.todayCalls} chamada(s) hoje${spend.model ? ` · modelo ${spend.model}` : ""}`} className="px-2.5 py-1 rounded-full bg-[#161f30] border border-[#1e2d45] text-slate-400 hover:text-white tabular-nums inline-flex items-center gap-1">
              <Wallet className="w-3.5 h-3.5" /> hoje {usd(spend.todayUSD)} · mês {usd(spend.monthUSD)}
            </Link>
          )}
        </div>
      </div>

      {!aiConfigured && (
        <div className="px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 text-sm">
          <TriangleAlert className="inline w-4 h-4 -mt-0.5 mr-1" /> A chave do provedor de IA do assistente ainda não foi configurada — o chat não vai responder.
          {canConfigureAi ? <> Configure em <Link href="/configuracoes?secao=integracoes-openai" className="underline">Configurações → Integrações → OpenAI / Anthropic</Link>.</> : " Peça ao administrador da plataforma."}
        </div>
      )}
      {!hasCompany && (
        <div className="px-4 py-3 rounded-xl border border-red-500/30 bg-red-500/10 text-red-200 text-sm">Seu usuário não está vinculado a uma empresa — o assistente não tem onde agir.</div>
      )}

      {/* ── Acesso ao assistente (o chat abre num modal) ── */}
      <div className="flex items-center gap-2 bg-gradient-to-r from-fuchsia-600/20 via-fuchsia-600/10 to-indigo-600/10 border border-fuchsia-500/35 rounded-2xl p-2 pl-4 shadow-lg shadow-fuchsia-900/10">
        <Bot className="w-5 h-5 text-fuchsia-300 flex-shrink-0" />
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && input.trim()) { e.preventDefault(); setChatOpen(true); send(input); } }}
          placeholder={`${firstName}, fale ou escreva: "me lembra…", "anota…", "abre chamado…", "o que tenho hoje?"`}
          className="flex-1 min-w-0 bg-transparent text-sm text-white placeholder-slate-400 focus:outline-none py-2"
        />
        {pending && <button onClick={() => setChatOpen(true)} className="text-[11px] px-2.5 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-200 whitespace-nowrap inline-flex items-center gap-1"><TriangleAlert className="w-3.5 h-3.5" /> confirmar</button>}
        {history.length > 0 && <button onClick={() => setChatOpen(true)} title="Abrir a conversa" className="hidden sm:block text-[11px] px-2.5 py-1.5 rounded-lg bg-[#161f30] border border-[#1e2d45] text-slate-300 hover:text-white whitespace-nowrap items-center gap-1 sm:inline-flex"><MessageSquare className="w-3.5 h-3.5" /> conversa</button>}
        <button onClick={() => { setChatOpen(true); toggleRecording(); }} disabled={sending || transcribing} title="Gravar áudio" className="w-10 h-10 flex-shrink-0 flex items-center justify-center rounded-xl bg-[#161f30] border border-[#1e2d45] text-slate-200 hover:border-fuchsia-500/50 disabled:opacity-40"><Mic className="w-4 h-4" /></button>
        <button onClick={() => { setChatOpen(true); if (input.trim()) send(input); }} title="Abrir o assistente (Ctrl/⌘ K)" className="h-10 flex-shrink-0 px-4 rounded-xl bg-fuchsia-600 hover:bg-fuchsia-500 text-white text-sm font-semibold whitespace-nowrap inline-flex items-center gap-1.5">{input.trim() ? <>Enviar <Send className="w-4 h-4" /></> : "Abrir"}</button>
      </div>

      <SuggestionsCard refreshKey={suggKey} onChanged={() => { loadFila(); loadNotes(); }} />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* ── Fila / Bloquinho / Entrada ── */}
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center gap-1 bg-[#0f1623] border border-[#1e2d45] rounded-xl p-1">
            {([
              ["fila", "Fila do dia", filaCount],
              ["bloquinho", "Bloquinho", openCount(myNotes)],
              ["entrada", "Entrada", openCount(inboxNotes)],
            ] as [typeof tab, string, number | null][]).map(([key, label, count]) => (
              <button key={key} onClick={() => { setTab(key); setQuadFilter(null); setKindFilter(null); setTagFilter(null); }} className={`flex-1 text-xs font-semibold py-2 rounded-lg transition-colors ${tab === key ? "bg-fuchsia-600/20 text-white border border-fuchsia-500/30" : "text-slate-400 hover:text-white"}`}>
                {label} {count !== null && <span className="ml-1 text-[10px] px-1.5 py-0.5 rounded-full bg-[#1a2535] text-slate-300">{count}</span>}
              </button>
            ))}
          </div>

          {tab === "fila" && (
            <div className="space-y-3">
              {filaLoading && !fila && <div className="text-xs text-slate-500 px-1">Montando a fila…</div>}
              {fila && totalFila === 0 && fila.atrasadosAntigos.length === 0 && <div className="bg-[#0f1623] border border-emerald-500/25 rounded-xl p-4 text-sm text-emerald-200"><CircleCheck className="inline w-4 h-4 -mt-0.5 mr-1.5" />Nada pedindo ação agora.</div>}
              {fila && fila.atrasadosAntigos.length > 0 && (
                <div className="bg-[#0f1623] border border-amber-500/30 rounded-xl p-3 flex items-center justify-between gap-3">
                  <div className="text-xs text-amber-200"><b>{fila.atrasadosAntigos.length}</b> atrasado(s) há mais de 7 dias. Não estão em "Hoje" de propósito: decida o destino de cada um.</div>
                  <button onClick={() => setTriage(true)} className="text-xs px-3 py-1.5 rounded-lg bg-amber-500 text-black font-semibold hover:bg-amber-400 whitespace-nowrap">Triagem →</button>
                </div>
              )}
              {fila && capped && ([
                ["Esperando por você", Hourglass, showLater ? fila.esperandoPorMim : capped.visible.esperandoPorMim, fila.esperandoPorMim.length],
                ["Hoje", CalendarDays, showLater ? fila.hoje : capped.visible.hoje, fila.hoje.length],
                ["Negociações", Repeat, showLater ? fila.followUps : capped.visible.followUps, fila.followUps.length],
                ["Sem próxima ação", CircleDashed, fila.semProximaAcao, fila.semProximaAcao.length],
                ["Financeiro", Banknote, fila.financeiro, fila.financeiro.length],
              ] as [string, LucideIcon, FilaItem[], number][]).map(([title, TitleIcon, items, total]) => items.length > 0 && (
                <div key={title} className="bg-[#0f1623] border border-[#1e2d45] rounded-xl p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-semibold text-white flex items-center gap-2"><TitleIcon className="w-4 h-4 text-fuchsia-300" />{title}</h3>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/25">{items.length < total ? `${items.length} de ${total}` : total}</span>
                  </div>
                  <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-0.5">
                    {items.map((it) => (
                      <div key={it.id} draggable={!!(it.noteId || it.projectTaskId)} onDragStart={(e) => { if (it.noteId) dragNote(e, it.noteId); else if (it.projectTaskId) dragProjTask(e, it.projectTaskId); }} title={it.noteId || it.projectTaskId ? "Arraste pra um quadrante da matriz" : undefined} className={`group flex items-start gap-2 px-2.5 py-2 rounded-lg bg-[#131c2c] hover:bg-[#182234] border border-transparent hover:border-[#253449] transition-colors ${it.noteId || it.projectTaskId ? "cursor-grab active:cursor-grabbing" : ""}`}>
                        {it.quadrant && <span className="mt-0.5"><QuadIcon q={it.quadrant} /></span>}
                        {it.tag && <span className={`mt-0.5 text-[9px] font-semibold px-1.5 py-0.5 rounded border flex-shrink-0 ${it.tag === "Oportunidade" ? "text-amber-300 bg-amber-500/15 border-amber-500/30" : "text-indigo-300 bg-indigo-500/15 border-indigo-500/30"}`}>{it.tag}</span>}
                        <a {...linkProps(it.link)} onClick={(e) => { const n = it.noteId && notes.find((x) => x.id === it.noteId); if (n) { e.preventDefault(); openFromMatrix(n); } }} className="flex-1 min-w-0">
                          <div className={`text-xs truncate ${it.overdue ? "text-red-300" : "text-slate-200"}`}>{it.overdue && <Late />}{it.title}</div>
                          {(it.sub || it.when) && <div className="text-[10px] text-slate-500 truncate">{it.sub}{it.sub && it.when ? " · " : ""}{fmtWhen(it.when)}{it.fromRoutine ? " · rotina" : ""}</div>}
                        </a>
                        {it.noteId && <OpenTaskButton tasks={notes.find((x) => x.id === it.noteId)?.projectTasks} compact />}
                        {it.kind === "whatsapp" && <button onClick={() => finalizarConversa(it)} title="Finalizar a conversa (não precisa responder)" className="flex-shrink-0 text-[11px] px-2 py-0.5 rounded bg-[#1a2535] text-slate-300 hover:bg-emerald-600/40 hover:text-white inline-flex items-center gap-1"><Check className="w-3 h-3" /> Finalizar</button>}
                        {it.kind === "followup" && <button onClick={() => excluirLead(it)} title="Excluir o lead de vez (não é negócio)" className="flex-shrink-0 text-[11px] px-2 py-0.5 rounded bg-[#1a2535] text-slate-400 hover:bg-red-600/40 hover:text-white inline-flex items-center gap-1"><Trash2 className="w-3 h-3" /> Excluir</button>}
                        {it.noteId && (
                          <div className="hidden group-hover:flex items-center gap-1 flex-shrink-0">
                            <button onClick={() => quick(it.noteId!, "done")} title="Feito" className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-600/30 text-emerald-200 hover:bg-emerald-600/50"><Check className="w-3 h-3" /></button>
                            <button onClick={() => quick(it.noteId!, "tomorrow")} title="Adiar pra amanhã" className="text-[11px] px-1.5 py-0.5 rounded bg-[#1a2535] text-slate-300 hover:text-white">+1d</button>
                            <button onClick={() => quick(it.noteId!, "week")} title="Adiar 7 dias" className="text-[11px] px-1.5 py-0.5 rounded bg-[#1a2535] text-slate-300 hover:text-white">+7d</button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {capped && capped.laterCount > 0 && (
                <button onClick={() => setShowLater((v) => !v)} className="w-full text-xs px-3 py-2 rounded-xl border border-dashed border-[#253449] text-slate-400 hover:text-white">
                  {showLater ? "Mostrar só as 7 de agora" : `Depois: mais ${capped.laterCount} item(ns) →`}
                </button>
              )}
              {!!fila?.entradaCount && (
                <button onClick={() => setTab("entrada")} className="w-full text-left text-xs px-3 py-2 rounded-xl bg-sky-500/10 border border-sky-500/25 text-sky-200 hover:bg-sky-500/15">
                  📥 <b>{fila.entradaCount}</b> na Entrada pra triar (rotinas — não cobram na fila) →
                </button>
              )}
              <button onClick={loadFila} className="text-[11px] text-slate-500 hover:text-slate-300 px-1 inline-flex items-center gap-1"><RefreshCw className="w-3 h-3" /> atualizar</button>
            </div>
          )}

          {(tab === "bloquinho" || tab === "entrada") && (
            <div className="space-y-3">
              {tab === "bloquinho" ? (
                <div className="bg-[#0f1623] border border-[#1e2d45] rounded-xl p-3 space-y-2">
                  <div className="flex gap-2">
                    <div className="flex items-center gap-0.5 bg-[#161f30] border border-[#1e2d45] rounded-lg p-0.5">
                      {(["TASK", "IDEA", "NOTE", "REMINDER"] as const).map((k) => (
                        <button key={k} onClick={() => setNoteKind(k)} title={KIND_LABEL[k]} className={`w-7 h-7 flex items-center justify-center rounded-md transition-colors ${noteKind === k ? "bg-fuchsia-600/25" : "opacity-50 hover:opacity-100"}`}><KindIcon kind={k} className="w-4 h-4" /></button>
                      ))}
                    </div>
                    <input value={noteInput} onChange={(e) => setNoteInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addNote(); }} placeholder="Anotar rápido e seguir…" autoFocus className="flex-1 bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-fuchsia-500/50" />
                    <button onClick={() => setNoteMore((v) => !v)} title="Prazo e etiquetas" className={`px-2 rounded-lg border text-xs ${noteMore ? "border-fuchsia-500/40 text-white" : "border-[#1e2d45] text-slate-400 hover:text-white"}`}><Ellipsis className="w-4 h-4" /></button>
                    <button onClick={addNote} disabled={!noteInput.trim()} className="px-3 rounded-lg bg-fuchsia-600 hover:bg-fuchsia-500 text-white text-xs disabled:opacity-40"><Plus className="w-4 h-4" /></button>
                  </div>
                  {noteMore && (
                    <div className="flex gap-2">
                      <input type="datetime-local" value={noteDue} onChange={(e) => setNoteDue(e.target.value)} className="flex-1 bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-slate-300" />
                      <input value={noteTags} onChange={(e) => setNoteTags(e.target.value)} placeholder="etiquetas: pessoal, financeiro…" className="flex-1 bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-slate-300 placeholder-slate-600" />
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 px-1">O que chegou das rotinas (Gmail, reels, alertas, Claude). Trie: feito, adiar, delegar ou arquivar. Diga no chat "sempre que chegar X, faça Y" pra automatizar.</div>
              )}

              <NoteFilters
                pool={pool}
                tags={allTags}
                quad={quadFilter} onQuad={setQuadFilter}
                kind={kindFilter} onKind={setKindFilter}
                tag={tagFilter} onTag={setTagFilter}
                showDone={showDone} onShowDone={setShowDone}
                showArchived={showArchived} onShowArchived={setShowArchived}
                shown={visibleNotes.length}
              />

              {tab !== "entrada" && <ResolvedToday refreshKey={notes} onChanged={() => { void loadNotes(); loadFila(); }} />}

              <div className="bg-[#0f1623] border border-[#1e2d45] rounded-xl p-2 space-y-1 max-h-[600px] overflow-y-auto">
                {visibleNotes.length === 0 && <div className="text-xs text-slate-500 px-2 py-3">{tab === "entrada" ? "Nada chegou das rotinas." : quadFilter || tagFilter || kindFilter ? "Nada com esse filtro." : "Bloquinho vazio. Anote acima ou mande \"anota: …\" no WhatsApp."}</div>}
                {visibleNotes.map((n) => (
                  <div key={n.id} id={`note-${n.id}`}><NoteItem
                    note={n}
                    users={users}
                    open={openNote === n.id}
                    onToggleOpen={() => setOpenNote(openNote === n.id ? null : n.id)}
                    onToggleDone={(doneNote) => toggleNote(n, doneNote)}
                    onDelete={() => { if (confirm("Excluir este item?")) deleteNote(n); }}
                    onSave={(patch) => saveNote(n.id, patch)}
                    onQuick={(op) => quick(n.id, op)}
                    contextOn={contextOn}
                    onChanged={() => { void loadNotes(); }}
                  /></div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* ── Matriz de Eisenhower ── */}
        <div className="lg:col-span-7 lg:sticky lg:top-4">
          <EisenhowerMatrix
            notes={notes.filter((n) => !n.done && !n.archivedAt)}
            isRoutine={isRoutine}
            filaIds={filaNoteIds}
            all={notes}
            users={users}
            onOpen={openFromMatrix}
            onMove={(id, q) => {
              const set = q === "anotado" ? { inMatrix: false } : { ...QUAD_FLAGS[q], inMatrix: true };
              setNotes((ns) => ns.map((x) => (x.id === id ? { ...x, ...set } : x)));
              quick(id, { set });
            }}
            onQuick={(id, op) => quick(id, op)}
            onDropProjectTask={async (taskId, q) => {
              const r = await fetch("/api/assistente/notas/de-tarefa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectTaskId: taskId, quadrant: q }) });
              if (!r.ok) { const j = await r.json().catch(() => ({})); alert(j.error ?? "Não consegui levar a tarefa pra matriz"); return null; }
              const n = await r.json();
              await Promise.all([loadNotes(), loadFila()]);
              return n.id as string;
            }}
            onFilter={(q) => { if (tab === "fila") setTab("bloquinho"); setQuadFilter(quadFilter === q ? null : q); }}
            activeFilter={tab === "fila" ? null : quadFilter}
          />
        </div>
      </div>

      {/* ── Triagem dos atrasados antigos ── */}
      {triage && fila && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-start justify-center p-4 overflow-y-auto" onClick={() => setTriage(false)}>
          <div className="w-full max-w-3xl bg-[#0f1623] border border-[#1e2d45] rounded-2xl mt-6" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-[#1e2d45] flex items-center justify-between">
              <div>
                <h2 className="font-bold">Triagem · {fila.atrasadosAntigos.length} atrasado(s) há mais de 7 dias</h2>
                <p className="text-xs text-slate-500">Pra cada um: já fiz · adiar · delegar · arquivar. O que sobrar continua aqui.</p>
              </div>
              <button onClick={() => setTriage(false)} className="text-slate-400 hover:text-white"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-3 space-y-1 max-h-[70vh] overflow-y-auto">
              {fila.atrasadosAntigos.length === 0 && <div className="text-sm text-emerald-200 px-2 py-4"><CircleCheck className="inline w-4 h-4 -mt-0.5 mr-1.5" />Tudo triado.</div>}
              {fila.atrasadosAntigos.map((it) => (
                <div key={it.id} className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-[#131c2c]">
                  {it.quadrant && <QuadIcon q={it.quadrant} />}
                  <a {...linkProps(it.link)} className="flex-1 min-w-[200px]">
                    <div className="text-xs text-slate-200 truncate">{it.title}</div>
                    <div className="text-[10px] text-slate-500">{it.sub}{it.sub ? " · " : ""}venceu {fmtWhen(it.when)}{it.fromRoutine ? " · rotina" : ""}</div>
                  </a>
                  {it.noteId ? (
                    <div className="flex items-center gap-1 flex-wrap">
                      <button onClick={() => quick(it.noteId!, "done")} className="text-[11px] px-2 py-1 rounded bg-emerald-600/30 text-emerald-200 hover:bg-emerald-600/50 inline-flex items-center gap-1"><Check className="w-3 h-3" /> feito</button>
                      <button onClick={() => quick(it.noteId!, "tomorrow")} className="text-[11px] px-2 py-1 rounded bg-[#1a2535] text-slate-300 hover:text-white">amanhã</button>
                      <button onClick={() => quick(it.noteId!, "week")} className="text-[11px] px-2 py-1 rounded bg-[#1a2535] text-slate-300 hover:text-white">+7d</button>
                      <button onClick={() => quick(it.noteId!, "nodate")} className="text-[11px] px-2 py-1 rounded bg-[#1a2535] text-slate-300 hover:text-white" title="Tira o prazo: fica no bloquinho sem entrar em Hoje">sem prazo</button>
                      {users.length > 0 && (
                        <select defaultValue="" onChange={(e) => { if (e.target.value) quick(it.noteId!, { delegate: e.target.value }); }} className="text-[11px] px-1.5 py-1 rounded bg-amber-500/15 border border-amber-500/30 text-amber-200">
                          <option value="">delegar…</option>
                          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                        </select>
                      )}
                      <button onClick={() => quick(it.noteId!, "archive")} className="text-[11px] px-2 py-1 rounded bg-[#1a2535] text-slate-400 hover:text-white" title="Arquivar"><Archive className="w-3.5 h-3.5" /></button>
                    </div>
                  ) : (
                    <a {...linkProps(it.link)} className="text-[11px] px-2 py-1 rounded bg-[#1a2535] text-slate-300 hover:text-white">abrir →</a>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── Chat (modal) ── */}
      {chatOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex justify-end" onClick={() => { if (!recording) setChatOpen(false); }}>
          <div className="w-full max-w-2xl h-full bg-[#0f1623] border-l border-[#1e2d45] flex flex-col shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-[#1e2d45] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-fuchsia-600/30 border border-fuchsia-500/40 flex items-center justify-center"><Bot className="w-4 h-4 text-fuchsia-200" /></span>
                <div>
                  <div className="text-sm font-semibold">Assistente</div>
                  <div className="text-[10px] text-slate-500">Esc fecha · Ctrl/⌘ K abre · o que ele criar aparece na hora na lista e na matriz</div>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button onClick={cycleSpeakMode} title="Quando o assistente responde falando (clique pra trocar)" className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded-lg border transition-colors ${speakMode === "off" ? "border-[#1e2d45] text-slate-500 hover:text-slate-300" : "border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-200 hover:bg-fuchsia-500/20"}`}>
                  {speakMode === "off" ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  {SPEAK_MODE_LABEL[speakMode]}
                </button>
                <button onClick={() => setChatOpen(false)} className="text-slate-400 hover:text-white px-2"><X className="w-4 h-4" /></button>
              </div>
            </div>

            <div className="px-5 py-4 space-y-4 flex-1 overflow-y-auto">
              {history.length === 0 && !sending && (
                <div className="text-slate-500 text-sm py-6 space-y-3">
                  <p className="text-slate-300">Oi, {firstName}. Exemplos do que dá pra fazer:</p>
                  <div className="grid sm:grid-cols-2 gap-2">
                    {[
                      "O que tenho pra hoje?",
                      "Anota: ideia de reels pro cliente Padaria sobre promoção de sexta",
                      "Me lembra amanhã às 9h de cobrar a aprovação da arte da Ótica",
                      "Abre chamado pra Clínica Sorriso: revisar banner do site, quinta 15h",
                      "Cria uma tarefa no projeto Site da Padaria: enviar wireframe, sexta",
                      "Como está o cliente Ótica Visão?",
                    ].map((ex) => (
                      <button key={ex} onClick={() => send(ex)} className="text-left text-xs px-3 py-2 rounded-lg bg-[#131c2c] border border-[#1e2d45] text-slate-300 hover:border-fuchsia-500/40 hover:text-white transition-colors">{ex}</button>
                    ))}
                  </div>
                </div>
              )}
              {history.map((m, i) => (
                <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                  {m.role === "assistant" && <div className="w-6 h-6 rounded-full bg-fuchsia-600/30 border border-fuchsia-500/40 flex items-center justify-center mr-2 flex-shrink-0 mt-1"><Bot className="w-3.5 h-3.5 text-fuchsia-200" /></div>}
                  <div className={`max-w-[85%] space-y-2`}>
                    <div className={`rounded-xl px-4 py-3 text-sm ${m.role === "user" ? "bg-indigo-600 text-white rounded-tr-sm" : "bg-[#162033] border border-[#1e2d45] text-slate-200 rounded-tl-sm"}`}>
                      {m.transcribed && <div className="text-[10px] text-indigo-200/80 mb-1 flex items-center gap-1"><Mic className="w-3 h-3" /> transcrito do áudio</div>}
                      {m.channel === "WHATSAPP" && <div className={`text-[10px] mb-1 flex items-center gap-1 ${m.role === "user" ? "text-indigo-200/80" : "text-slate-500"}`}><Smartphone className="w-3 h-3" /> pelo WhatsApp</div>}
                      <RichText text={m.content} />
                    </div>
                    {m.role === "assistant" && m.content && (
                      <button onClick={() => speak(i, m.content)} title={speaking?.idx === i ? "Parar" : "Ouvir esta resposta"} className={`flex items-center gap-1 text-[11px] px-2 py-1 rounded-lg transition-colors ${speaking?.idx === i ? "text-fuchsia-200 bg-fuchsia-500/10" : "text-slate-500 hover:text-slate-200"}`}>
                        {speaking?.idx === i && speaking.state === "playing" ? <Square className="w-3 h-3 fill-current" /> : <Volume2 className="w-3.5 h-3.5" />}
                        {speaking?.idx === i ? (speaking.state === "loading" ? "gerando áudio…" : "parar") : "ouvir"}
                      </button>
                    )}
                    {m.actions && m.actions.length > 0 && (
                      <div className="space-y-1">
                        {m.actions.map((a, j) => (
                          <div key={j} className={`flex items-center gap-2 text-xs px-3 py-2 rounded-lg border ${a.ok ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-200" : "bg-red-500/10 border-red-500/25 text-red-200"}`}>
                            {a.ok ? <CircleCheck className="w-4 h-4 flex-shrink-0" /> : <CircleX className="w-4 h-4 flex-shrink-0" />}
                            <span className="flex-1 truncate">{a.message}</span>
                            {a.link && <a {...linkProps(a.link)} className="px-2 py-0.5 rounded bg-[#1a2535] border border-[#253449] text-slate-300 hover:text-white">Abrir</a>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {pending && (
                <div className="ml-8 px-4 py-3 rounded-xl border border-amber-500/40 bg-amber-500/10 space-y-2">
                  <div className="text-xs font-semibold text-amber-200">Confirmação necessária</div>
                  <div className="text-sm text-amber-100">{pending.summary}</div>
                  <div className="flex gap-2">
                    <button onClick={() => resolvePending("confirm")} disabled={sending} className="text-xs px-3 py-1.5 rounded-lg bg-amber-500 text-black font-semibold hover:bg-amber-400 disabled:opacity-40">Confirmar</button>
                    <button onClick={() => resolvePending("cancel")} disabled={sending} className="text-xs px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-300 hover:text-white disabled:opacity-40">Cancelar</button>
                  </div>
                </div>
              )}
              {(sending || transcribing) && (
                <div className="flex items-center gap-2 text-xs text-slate-500 ml-8">
                  <span className="w-1.5 h-1.5 bg-fuchsia-400 rounded-full animate-bounce" /><span className="w-1.5 h-1.5 bg-fuchsia-400 rounded-full animate-bounce [animation-delay:150ms]" /><span className="w-1.5 h-1.5 bg-fuchsia-400 rounded-full animate-bounce [animation-delay:300ms]" />
                  {transcribing ? "transcrevendo…" : "pensando…"}
                </div>
              )}
              {chatErr && <p className="text-xs text-red-400 text-center">{chatErr}</p>}
              <div ref={bottomRef} />
            </div>
            <div className="px-4 py-3 border-t border-[#1e2d45] flex items-end gap-2">
              <button
                onClick={toggleRecording}
                disabled={sending || transcribing}
                title={recording ? "Parar e enviar" : "Gravar áudio"}
                className={`flex-shrink-0 w-10 h-10 flex items-center justify-center rounded-xl border transition-colors ${recording ? "bg-red-600 border-red-500 text-white animate-pulse" : "bg-[#161f30] border-[#1e2d45] text-slate-300 hover:text-white hover:border-fuchsia-500/50"} disabled:opacity-40`}
              >
                {recording ? <Square className="w-4 h-4 fill-current" /> : <Mic className="w-4 h-4" />}
              </button>
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }}
                rows={1}
                placeholder={recording ? "Gravando… clique em ■ pra enviar" : "Escreva ou grave: \"me lembra…\", \"abre chamado…\", \"anota…\", \"o que tenho hoje?\""}
                className="flex-1 bg-[#0a1120] border border-[#1e2d45] rounded-xl px-4 py-2.5 text-sm text-white placeholder-slate-600 resize-none focus:outline-none focus:border-fuchsia-500/50"
                style={{ minHeight: 40, maxHeight: 120 }}
              />
              <button onClick={() => send(input)} disabled={sending || !input.trim()} className="flex-shrink-0 w-10 h-10 flex items-center justify-center rounded-xl bg-fuchsia-600 hover:bg-fuchsia-500 disabled:opacity-40 text-white"><Send className="w-4 h-4" /></button>
            </div>
          </div>
        </div>
      )}

      {/* Acesso flutuante (quando a barra do topo sai da tela) */}
      {!chatOpen && (
        <button onClick={() => setChatOpen(true)} title="Assistente (Ctrl/⌘ K)" className="fixed bottom-6 right-6 z-40 w-14 h-14 rounded-2xl bg-fuchsia-600 hover:bg-fuchsia-500 text-2xl shadow-xl shadow-fuchsia-900/40 flex items-center justify-center">
          <Bot className="w-7 h-7 text-white" />{pending && <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-amber-400 border-2 border-[#080b12]" />}
        </button>
      )}
    </div>
  );
}

/* ── Filtros da lista (um botão só: matriz, tipo, # e o que mostrar) ──────── */
function NoteFilters({ pool, tags, quad, onQuad, kind, onKind, tag, onTag, showDone, onShowDone, showArchived, onShowArchived, shown }: {
  pool: Note[]; tags: string[];
  quad: Slot | null; onQuad: (q: Slot | null) => void;
  kind: string | null; onKind: (k: string | null) => void;
  tag: string | null; onTag: (t: string | null) => void;
  showDone: boolean; onShowDone: (v: boolean) => void;
  showArchived: boolean; onShowArchived: (v: boolean) => void;
  shown: number;
}) {
  const [open, setOpen] = useState(false);
  const live = pool.filter((x) => !x.done && !x.archivedAt);
  const activeCount = [quad, kind, tag].filter(Boolean).length + (showDone ? 1 : 0) + (showArchived ? 1 : 0);
  const clear = () => { onQuad(null); onKind(null); onTag(null); onShowDone(false); onShowArchived(false); };
  const opt = (on: boolean) => `w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-[12px] transition-colors ${on ? "bg-fuchsia-500/15 text-white" : "text-slate-400 hover:bg-white/5 hover:text-white"}`;
  const Box = ({ on }: { on: boolean }) => (
    <span className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 border ${on ? "bg-fuchsia-500 border-fuchsia-500 text-white" : "border-[#2a3d56] text-transparent"}`}><Check className="w-3 h-3" strokeWidth={3} /></span>
  );
  const Section = ({ title }: { title: string }) => <div className="px-2 pt-2 pb-1 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">{title}</div>;
  const Chip = ({ children, onClear }: { children: React.ReactNode; onClear: () => void }) => (
    <span className="inline-flex items-center gap-1 text-[10px] pl-2 pr-1 py-0.5 rounded-full bg-fuchsia-600/20 border border-fuchsia-500/35 text-white">
      {children}<button onClick={onClear} title="Tirar filtro" className="text-fuchsia-200 hover:text-white"><X className="w-3 h-3" /></button>
    </span>
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-1">
      <div className="relative">
        <button
          onClick={() => setOpen((v) => !v)}
          title={activeCount > 0 ? `${activeCount} filtro(s) ativo(s)` : "Filtros"}
          className={`relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs transition-colors ${activeCount > 0 ? "bg-fuchsia-500/20 border-fuchsia-500/40 text-fuchsia-100" : "bg-[#0f1623] border-[#1e2d45] text-slate-400 hover:text-white hover:border-slate-600"}`}
        >
          <Filter className="w-3.5 h-3.5" strokeWidth={2.25} /> Filtros
          {activeCount > 0 && <span className="min-w-[16px] h-4 px-1 rounded-full bg-fuchsia-500 text-white text-[10px] font-bold flex items-center justify-center">{activeCount}</span>}
        </button>
        {open && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
            <div className="absolute left-0 top-full mt-1.5 z-20 w-64 max-h-[70vh] overflow-y-auto bg-[#0c1220] border border-[#1e2d45] rounded-xl shadow-xl p-1.5">
              <Section title="Matriz" />
              {([...Object.keys(QUAD), "anotado"] as Slot[]).map((q) => (
                <button key={q} onClick={() => onQuad(quad === q ? null : q)} title={q === "anotado" ? ANOTADO.hint : QUAD[q].hint} className={opt(quad === q)}>
                  <Box on={quad === q} /><SlotIcon s={q} /><span className="flex-1 text-left">{slotLabel(q)}</span>
                  <span className="text-[10px] text-slate-500 tabular-nums">{live.filter((x) => slotOf(x) === q).length}</span>
                </button>
              ))}
              <Section title="Tipo" />
              {(["TASK", "REMINDER", "IDEA", "NOTE"] as const).map((k) => (
                <button key={k} onClick={() => onKind(kind === k ? null : k)} className={opt(kind === k)}>
                  <Box on={kind === k} /><KindIcon kind={k} /><span className="flex-1 text-left">{KIND_LABEL[k]}</span>
                  <span className="text-[10px] text-slate-500 tabular-nums">{live.filter((x) => x.kind === k).length}</span>
                </button>
              ))}
              {tags.length > 0 && (
                <>
                  <Section title="Etiquetas" />
                  {tags.map((t) => (
                    <button key={t} onClick={() => onTag(tag === t ? null : t)} className={opt(tag === t)}>
                      <Box on={tag === t} /><span className="flex-1 text-left">#{t}</span>
                      <span className="text-[10px] text-slate-500 tabular-nums">{live.filter((x) => (x.tags ?? []).includes(t)).length}</span>
                    </button>
                  ))}
                </>
              )}
              <Section title="Mostrar também" />
              <button onClick={() => onShowDone(!showDone)} className={opt(showDone)}><Box on={showDone} /><CircleCheck className="w-3.5 h-3.5 text-emerald-400" /><span className="flex-1 text-left">Concluídas</span></button>
              <button onClick={() => onShowArchived(!showArchived)} className={opt(showArchived)}><Box on={showArchived} /><Archive className="w-3.5 h-3.5 text-slate-400" /><span className="flex-1 text-left">Arquivadas</span></button>
              {activeCount > 0 && (
                <button onClick={clear} className="w-full mt-1 px-2 py-1.5 rounded-lg text-[12px] text-slate-500 hover:text-white hover:bg-white/5 transition-colors border-t border-[#1e2d45]">Limpar filtros</button>
              )}
            </div>
          </>
        )}
      </div>
      {quad && <Chip onClear={() => onQuad(null)}><SlotIcon s={quad} className="w-3 h-3" /> {slotLabel(quad)}</Chip>}
      {kind && <Chip onClear={() => onKind(null)}><KindIcon kind={kind} className="w-3 h-3" /> {KIND_LABEL[kind]}</Chip>}
      {tag && <Chip onClear={() => onTag(null)}>#{tag}</Chip>}
      {showDone && <Chip onClear={() => onShowDone(false)}>concluídas</Chip>}
      {showArchived && <Chip onClear={() => onShowArchived(false)}>arquivadas</Chip>}
      <span className="flex-1" />
      <span className="text-[10px] text-slate-500 tabular-nums">{shown} {shown === 1 ? "item" : "itens"}</span>
    </div>
  );
}

/* ── Matriz de Eisenhower (visão) ─────────────────────────────────────────── */
/** Cor da origem do card na matriz (a barra da esquerda). */
const ORIGIN = {
  bloquinho: { label: "Bloquinho", bar: "border-l-fuchsia-400", dot: "bg-fuchsia-400" },
  entrada:   { label: "Entrada",   bar: "border-l-sky-400",     dot: "bg-sky-400" },
} as const;
const MATRIX_ORDER: Quadrant[] = ["fazer", "agendar", "delegar", "eliminar"]; // linhas: importante/não · colunas: urgente/não

function EisenhowerMatrix({ notes, all, users, isRoutine, filaIds, onOpen, onMove, onQuick, onDropProjectTask, onFilter, activeFilter }: {
  notes: Note[]; all: Note[]; users: CompanyUser[]; isRoutine: (n: Note) => boolean; filaIds: Set<string>;
  onOpen: (n: Note) => void; onMove: (id: string, q: Slot) => void;
  onDropProjectTask: (taskId: string, q: Quadrant) => Promise<string | null>;
  onQuick: (id: string, op: QuickOp) => void; onFilter: (q: Slot) => void; activeFilter: Slot | null;
}) {
  const [over, setOver] = useState<Slot | null>(null);
  const [now] = useState(() => Date.now());
  // Depois de soltar num quadrante: a ação que ele pede (delegar pra quem, agendar quando, arquivar).
  const [after, setAfter] = useState<{ id: string; q: Quadrant } | null>(null);
  const loose = notes.filter((n) => n.inMatrix === false);
  const byQuad = (q: Quadrant) => notes
    .filter((n) => n.inMatrix !== false && quadrantOf(n) === q)
    .sort((a, b) => (a.dueAt ? new Date(a.dueAt).getTime() : Infinity) - (b.dueAt ? new Date(b.dueAt).getTime() : Infinity));

  return (
    <div className="bg-[#0f1623] border border-[#1e2d45] rounded-xl p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Matriz de Eisenhower</h3>
          <p className="text-[10px] text-slate-500">Arraste da lista (fila, bloquinho, entrada) ou entre quadrantes · clique pra abrir na lista</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-slate-400 whitespace-nowrap" title="A barra da esquerda é de onde o item veio; fundo verde = está na fila do dia">
          {Object.values(ORIGIN).map((o) => <span key={o.label} className="inline-flex items-center gap-1"><span className={`w-1 h-3 rounded-full ${o.dot}`} />{o.label}</span>)}
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-emerald-500/30 border border-emerald-400/60" />Fila do dia</span>
        </div>
      </div>

      <div className="grid grid-cols-[18px_1fr_1fr] gap-2">
        <div />
        <div className="text-[10px] uppercase tracking-wider text-slate-500 text-center">Urgente</div>
        <div className="text-[10px] uppercase tracking-wider text-slate-500 text-center">Não urgente</div>
        {MATRIX_ORDER.map((q, i) => {
          const items = byQuad(q);
          return [
            i % 2 === 0 && (
              <div key={`${q}-axis`} className="flex items-center justify-center">
                <span className="text-[10px] uppercase tracking-wider text-slate-500 whitespace-nowrap [writing-mode:vertical-rl] rotate-180">{i === 0 ? "Importante" : "Não importante"}</span>
              </div>
            ),
            <div
              key={q}
              {...dropProps(q)}
              className={`rounded-xl border p-2 flex flex-col min-h-[220px] transition-colors ${QUAD[q].cls.replace(/text-[^ ]+/, "")} ${over === q ? "ring-2 ring-fuchsia-400/60" : ""}`}
            >
              <button onClick={() => onFilter(q)} title="Filtrar a lista por este quadrante" className={`flex items-center justify-between gap-2 mb-1.5 text-left ${activeFilter === q ? "underline underline-offset-4" : ""}`}>
                <span className="text-xs font-semibold text-white inline-flex items-center gap-1.5"><QuadIcon q={q} /> {QUAD[q].label} <span className="text-[10px] text-slate-400 font-normal hidden xl:inline">· {QUAD[q].hint}</span></span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-black/25 text-slate-200 tabular-nums">{items.length}</span>
              </button>
              {after?.q === q && <AfterDrop note={all.find((n) => n.id === after.id)} q={q} users={users} onQuick={(op) => { onQuick(after.id, op); setAfter(null); }} onClose={() => setAfter(null)} />}
              <div className="space-y-1 overflow-y-auto max-h-[300px] pr-0.5 flex-1">
                {items.length === 0 && <div className="text-[10px] text-slate-500 px-1 py-2">{over === q ? "Solte aqui" : "—"}</div>}
                {items.map((n) => {
                  const late = !!n.dueAt && new Date(n.dueAt).getTime() < now;
                  return (
                    <div
                      key={n.id}
                      draggable
                      onDragStart={(e) => dragNote(e, n.id)}
                      title={`${isRoutine(n) ? ORIGIN.entrada.label : ORIGIN.bloquinho.label}${filaIds.has(n.id) ? " · na fila do dia" : ""}`}
                      className={`group flex items-start gap-1.5 px-2 py-1.5 rounded-lg border-l-[3px] ${isRoutine(n) ? ORIGIN.entrada.bar : ORIGIN.bloquinho.bar} ${filaIds.has(n.id) ? "bg-emerald-500/15 hover:bg-emerald-500/25" : "bg-[#0f1623]/80 hover:bg-[#182234]"} cursor-grab active:cursor-grabbing`}
                    >
                      <span className="mt-0.5"><KindIcon kind={n.kind} className="w-3 h-3" /></span>
                      <button onClick={() => onOpen(n)} className="flex-1 min-w-0 text-left">
                        <div className={`text-[11px] leading-snug line-clamp-2 ${late ? "text-red-300" : "text-slate-200"}`}>{n.title}</div>
                        {n.delegated ? <div className="text-[9px] text-amber-300/80 truncate">→ {n.delegated.to ?? "delegado"} · {TICKET_STATUS[n.delegated.status ?? ""] ?? "chamado"}</div> : (n.dueAt || n.tags?.length) ? <div className="text-[9px] text-slate-500 truncate">{n.dueAt ? <>{late && <Late />}{fmtWhen(n.dueAt)}</> : ""}{n.dueAt && n.tags?.length ? " · " : ""}{(n.tags ?? []).slice(0, 2).map((t) => `#${t}`).join(" ")}</div> : null}
                      </button>
                      {n.projectTasks?.length ? <a {...linkProps(n.projectTasks[0].link)} title={`Abrir tarefa: ${n.projectTasks.map((x) => x.title).join(" · ")}`} className="flex-shrink-0 mt-0.5 text-indigo-300 hover:text-white"><ExternalLink className="w-3 h-3" /></a> : null}
                      <div className="hidden group-hover:flex items-center gap-0.5 flex-shrink-0">
                        <button onClick={() => onQuick(n.id, "done")} title="Feito" className="text-[10px] px-1 py-0.5 rounded bg-emerald-600/30 text-emerald-200 hover:bg-emerald-600/50"><Check className="w-3 h-3" /></button>
                        {q === "eliminar" && <button onClick={() => onQuick(n.id, "archive")} title="Arquivar" className="text-[10px] px-1 py-0.5 rounded bg-[#1a2535] text-slate-300 hover:text-white"><Archive className="w-3 h-3" /></button>}
                        <button onClick={() => onMove(n.id, "anotado")} title="Tirar da matriz (continua na lista, só anotado)" className="text-[10px] px-1 py-0.5 rounded bg-[#1a2535] text-slate-400 hover:text-white"><X className="w-3 h-3" /></button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>,
          ];
        })}
      </div>

      {/* Fora da matriz: segue na lista, só não ocupa quadrante. */}
      <div {...dropProps("anotado")} className={`rounded-xl border border-dashed p-2 transition-colors ${over === "anotado" ? "border-fuchsia-400/60 bg-fuchsia-500/5" : "border-[#253449]"}`}>
        <button onClick={() => onFilter("anotado")} title="Filtrar a lista pelos só anotados" className={`flex items-center justify-between gap-2 w-full text-left ${loose.length ? "mb-1.5" : ""} ${activeFilter === "anotado" ? "underline underline-offset-4" : ""}`}>
          <span className="text-xs font-semibold text-slate-300 inline-flex items-center gap-1.5"><SlotIcon s="anotado" /> {ANOTADO.label} <span className="text-[10px] text-slate-500 font-normal">· solte aqui pra tirar da matriz sem concluir nem excluir</span></span>
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-black/25 text-slate-300 tabular-nums">{loose.length}</span>
        </button>
        {loose.length > 0 && (
          <div className="flex flex-wrap gap-1 max-h-[120px] overflow-y-auto">
            {loose.map((n) => (
              <button key={n.id} draggable onDragStart={(e) => dragNote(e, n.id)} onClick={() => onOpen(n)} title="Arraste pra um quadrante pra voltar à matriz" className={`max-w-[220px] inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded-lg bg-[#131c2c] border border-[#1e2d45] border-l-[3px] ${isRoutine(n) ? ORIGIN.entrada.bar : ORIGIN.bloquinho.bar} text-slate-300 hover:text-white cursor-grab active:cursor-grabbing`}>
                <KindIcon kind={n.kind} className="w-3 h-3" /><span className="truncate">{n.title}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  function dropProps(q: Slot) {
    return {
      onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== q) setOver(q); },
      onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o === q ? null : o)); },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault(); setOver(null);
        const taskId = e.dataTransfer.getData(DND_PROJTASK);
        if (taskId) {
          // Tarefa de projeto da fila: vira item que acompanha a tarefa; depois pergunta o próximo passo.
          if (q === "anotado") return;
          onDropProjectTask(taskId, q as Quadrant).then((noteId) => { if (noteId && q !== "fazer") setAfter({ id: noteId, q: q as Quadrant }); });
          return;
        }
        const id = e.dataTransfer.getData(DND_NOTE);
        const n = all.find((x) => x.id === id);
        if (!id || !n) return; // link, texto ou item que não é do bloquinho: ignora
        onMove(id, q);
        // Pergunta o próximo passo do quadrante quando ainda falta.
        const needs = n && q !== "anotado" && (q === "delegar" ? !n.delegated && users.length > 0 : q === "agendar" ? !n.dueAt : q === "eliminar");
        setAfter(needs ? { id, q: q as Quadrant } : null);
      },
    };
  }
}

/** Logo depois de soltar: o que o quadrante pede pra esse item. */
function AfterDrop({ note, q, users, onQuick, onClose }: { note?: Note; q: Quadrant; users: CompanyUser[]; onQuick: (op: QuickOp) => void; onClose: () => void }) {
  if (!note) return null;
  const btn = "text-[10px] px-2 py-0.5 rounded-full bg-black/30 border border-white/10 text-slate-200 hover:text-white";
  return (
    <div className="mb-1.5 px-2 py-1.5 rounded-lg bg-black/30 border border-white/10 space-y-1">
      <div className="text-[10px] text-slate-300 truncate">“{note.title}”: {q === "delegar" ? "pra quem?" : q === "agendar" ? "pra quando?" : "arquivar?"}</div>
      <div className="flex flex-wrap items-center gap-1">
        {q === "delegar" && (
          <select autoFocus defaultValue="" onChange={(e) => { if (e.target.value) onQuick({ delegate: e.target.value }); }} className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-200">
            <option value="">delegar pra…</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        )}
        {q === "agendar" && <><button onClick={() => onQuick("tomorrow")} className={btn}>amanhã</button><button onClick={() => onQuick("week")} className={btn}>daqui 7 dias</button></>}
        {q === "eliminar" && <button onClick={() => onQuick("archive")} className={`${btn} inline-flex items-center gap-1`}><Archive className="w-3 h-3" /> arquivar</button>}
        <button onClick={onClose} className="text-[10px] px-2 py-0.5 text-slate-400 hover:text-white">{q === "eliminar" ? "manter" : "depois"}</button>
      </div>
    </div>
  );
}

/** Item do bloquinho: fechado mostra resumo; aberto mostra tudo e permite editar. */
type QuickOp = "done" | "reopen" | "tomorrow" | "week" | "nodate" | "archive" | "unarchive" | "delete" | { set: Partial<{ important: boolean; urgent: boolean; inMatrix: boolean }> } | { delegate: string };

function NoteItem({ note, users, open, onToggleOpen, onToggleDone, onDelete, onSave, onQuick, contextOn, onChanged }: {
  contextOn: boolean; onChanged: () => void;
  note: Note; users: CompanyUser[]; open: boolean; onToggleOpen: () => void; onToggleDone: (doneNote?: string) => void; onDelete: () => void;
  onSave: (patch: Partial<Pick<Note, "title" | "body" | "dueAt" | "kind" | "tags">>) => Promise<boolean>;
  onQuick: (op: QuickOp) => void;
}) {
  const q = quadrantOf(note);
  const slot = slotOf(note);
  const overdue = !!note.dueAt && !note.done && new Date(note.dueAt) < new Date();
  const [editing, setEditing] = useState(false);
  const [concluding, setConcluding] = useState(false);
  const [doneNote, setDoneNote] = useState("");
  const [tags, setTags] = useState((note.tags ?? []).join(", "));
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body ?? "");
  const [kind, setKind] = useState(note.kind);
  const [due, setDue] = useState(note.dueAt ? toLocalInput(note.dueAt) : "");
  const [saving, setSaving] = useState(false);

  useEffect(() => { setTitle(note.title); setBody(note.body ?? ""); setKind(note.kind); setTags((note.tags ?? []).join(", ")); setDue(note.dueAt ? toLocalInput(note.dueAt) : ""); setEditing(false); setConcluding(false); setDoneNote(""); }, // eslint-disable-next-line react-hooks/exhaustive-deps
  [note.id, note.title, note.body, note.kind, note.dueAt, note.done, (note.tags ?? []).join(",")]); // mudar o quadrante não fecha a edição

  async function save() {
    setSaving(true);
    const ok = await onSave({ title: title.trim(), body: body.trim() || null, kind, dueAt: due ? new Date(due).toISOString() : null, tags: tags.split(/[,;]/).map((t) => t.trim().toLowerCase().replace(/^#/, "")).filter(Boolean) });
    setSaving(false);
    if (ok) setEditing(false);
  }

  return (
    <div draggable={!open && !note.done && !note.archivedAt} onDragStart={(e) => dragNote(e, note.id)} className={`group rounded-lg border transition-colors ${!open && !note.done && !note.archivedAt ? "cursor-grab active:cursor-grabbing" : ""} ${open ? "bg-[#131c2c] border-fuchsia-500/30" : "bg-[#131c2c] border-transparent hover:border-[#253449]"} ${note.done || note.archivedAt ? "opacity-60" : ""}`}>
      <div className="flex items-start gap-2 px-2.5 py-2">
        <button onClick={() => { if (note.done) onToggleDone(); else { if (!open) onToggleOpen(); setConcluding(true); } }} title={note.done ? "Reabrir" : "Concluir"} className="mt-0.5 flex-shrink-0">{note.done ? <CircleCheck className="w-4 h-4 text-emerald-400" /> : <KindIcon kind={note.kind} className="w-4 h-4" />}</button>
        <button onClick={onToggleOpen} className="flex-1 min-w-0 text-left">
          <div className={`text-xs ${note.done ? "line-through text-slate-500" : overdue ? "text-red-300" : "text-slate-200"} ${open ? "" : "truncate"}`}>{note.archivedAt && <Archive className="inline w-3 h-3 -mt-0.5 mr-1 text-slate-500" />}{note.title}</div>
          {!open && <div className="text-[10px] text-slate-500 truncate flex items-center gap-1"><SlotIcon s={slot} className="w-3 h-3" /><span className="truncate">{note.dueAt ? <>{" · "}{overdue && <Late />}{fmtWhen(note.dueAt)}</> : ""}{note.tags?.length ? ` · ${note.tags.map((t) => `#${t}`).join(" ")}` : ""}{note.body ? ` · ${note.body}` : ""}</span></div>}
        </button>
        {/* Links de referência (site, post do Instagram…): copiar e abrir sem entrar no item.
            Aberto, os do corpo já aparecem no texto; fechado, mostra os do título e do corpo. */}
        {extractLinks(open ? note.title : `${note.title}\n${note.body ?? ""}`).slice(0, 2).map((h) => <span key={h} className="mt-0.5"><LinkActions href={h} /></span>)}
        <span className={open ? "hidden" : "contents"}><ContextSeal note={note} contextOn={contextOn} /></span>
        {!open && <DelegatedChip d={note.delegated} compact />}
        {!open && <OpenTaskButton tasks={note.projectTasks} compact />}
        {!note.done && !note.archivedAt && (
          <div className="hidden group-hover:flex items-center gap-1 flex-shrink-0">
            <button onClick={() => onQuick("tomorrow")} title="Adiar pra amanhã 9h" className="text-[10px] px-1.5 py-0.5 rounded bg-[#1a2535] text-slate-300 hover:text-white">+1d</button>
            <button onClick={() => onQuick("week")} title="Adiar 7 dias" className="text-[10px] px-1.5 py-0.5 rounded bg-[#1a2535] text-slate-300 hover:text-white">+7d</button>
            <button onClick={() => onQuick("archive")} title="Arquivar (guardar sem ocupar espaço)" className="text-[10px] px-1.5 py-0.5 rounded bg-[#1a2535] text-slate-300 hover:text-white"><Archive className="w-3 h-3" /></button>
          </div>
        )}
        <button onClick={onDelete} className="text-slate-600 hover:text-red-400 flex-shrink-0 mt-0.5" title="Excluir"><X className="w-3.5 h-3.5" /></button>
      </div>

      {open && !editing && (
        <div className="px-2.5 pb-2.5 space-y-2">
          <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-1">
            <span>{KIND_LABEL[note.kind]}{note.dueAt ? ` · ${fmtWhen(note.dueAt)}` : ""} · criado {fmtWhen(note.createdAt)}{note.source && SOURCE_LABEL[note.source] ? ` ${SOURCE_LABEL[note.source]}` : ""}</span>
            {(note.tags ?? []).map((t) => <span key={t} className="px-1.5 py-0.5 rounded-full bg-fuchsia-500/10 border border-fuchsia-500/25 text-fuchsia-200">#{t}</span>)}
          </div>
          {/* Matriz de Eisenhower: dois toggles + ação do quadrante */}
          {!note.done && (
            <div className="flex flex-wrap items-center gap-1.5">
              {slot === "anotado"
                ? <span className="text-[10px] px-2 py-0.5 rounded-full border border-slate-500/30 bg-slate-500/10 text-slate-300 inline-flex items-center gap-1"><SlotIcon s="anotado" className="w-3 h-3" /> {ANOTADO.label}</span>
                : <span className={`text-[10px] px-2 py-0.5 rounded-full border ${QUAD[q].cls} inline-flex items-center gap-1`}><QuadIcon q={q} className="w-3 h-3" /> {QUAD[q].label}</span>}
              <button onClick={() => onQuick({ set: { important: !(note.important ?? true), inMatrix: true } })} className={`text-[10px] px-2 py-0.5 rounded-full border ${(note.important ?? true) ? "bg-fuchsia-600/20 border-fuchsia-500/40 text-white" : "bg-[#0f1623] border-[#253449] text-slate-500"}`}>importante</button>
              <button onClick={() => onQuick({ set: { urgent: !(note.urgent ?? false), inMatrix: true } })} className={`text-[10px] px-2 py-0.5 rounded-full border ${(note.urgent ?? false) ? "bg-fuchsia-600/20 border-fuchsia-500/40 text-white" : "bg-[#0f1623] border-[#253449] text-slate-500"}`}>urgente</button>
              <button onClick={() => onQuick({ set: { inMatrix: slot === "anotado" } })} title={slot === "anotado" ? "Voltar pra matriz" : "Tirar da matriz sem concluir nem excluir"} className="text-[10px] px-2 py-0.5 rounded-full border bg-[#0f1623] border-[#253449] text-slate-400 hover:text-white">{slot === "anotado" ? "pôr na matriz" : "tirar da matriz"}</button>
              <span className="flex-1" />
              {slot !== "anotado" && q === "delegar" && !note.delegated && users.length > 0 && (
                <select defaultValue="" onChange={(e) => { if (e.target.value) onQuick({ delegate: e.target.value }); }} className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-200">
                  <option value="">delegar pra…</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              )}
              {slot !== "anotado" && q === "eliminar" && !note.archivedAt && <button onClick={() => onQuick("archive")} className="text-[10px] px-2 py-0.5 rounded-full bg-slate-500/15 border border-slate-500/30 text-slate-300 hover:text-white inline-flex items-center gap-1"><Archive className="w-3 h-3" /> arquivar</button>}
              {slot !== "anotado" && q === "agendar" && !note.dueAt && <button onClick={() => onQuick("week")} className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 hover:text-white inline-flex items-center gap-1"><CalendarDays className="w-3 h-3" /> marcar pra daqui 7 dias</button>}
              {note.archivedAt && <button onClick={() => onQuick("unarchive")} className="text-[10px] px-2 py-0.5 rounded-full bg-[#1a2535] border border-[#253449] text-slate-300 hover:text-white inline-flex items-center gap-1"><ArchiveRestore className="w-3 h-3" /> desarquivar</button>}
            </div>
          )}
          {note.delegated && (
            <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
              <DelegatedChip d={note.delegated} />
              <span>delegado{note.delegated.at ? ` em ${fmtWhen(note.delegated.at)}` : ""} · some sozinho quando {note.delegated.task ? "a tarefa for concluída no projeto" : "o chamado for resolvido"}</span>
            </div>
          )}
          {note.projectTasks?.length ? (
            <div className="space-y-1">
              <OpenTaskButton tasks={note.projectTasks} />
              {!note.done && <div className="text-[10px] text-slate-500">Some sozinho quando {note.projectTasks.length > 1 ? "as tarefas forem concluídas" : "a tarefa for concluída"}.</div>}
            </div>
          ) : null}
          {note.body && <LinkedText text={note.body} className="text-xs text-slate-300 whitespace-pre-wrap break-words bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2" linkClass="text-indigo-300 hover:text-indigo-200" />}
          <NoteContext note={note} contextOn={contextOn} onChanged={onChanged} onApplyMatrix={(m) => onQuick({ set: { ...m, inMatrix: true } })} />
          {note.done && note.doneNote && (
            <div className="text-xs text-emerald-200 whitespace-pre-wrap break-words bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-2">
              <span className="text-[10px] uppercase tracking-wide text-emerald-400/80 block mb-0.5">O que foi feito</span><LinkedText text={note.doneNote} linkClass="text-emerald-100" />
            </div>
          )}

          {concluding ? (
            <div className="space-y-1.5 bg-[#0f1623] border border-emerald-500/30 rounded-lg px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-emerald-400/80">Concluir — o que foi feito? (opcional)</div>
              <textarea value={doneNote} onChange={(e) => setDoneNote(e.target.value)} rows={2} autoFocus placeholder="Ex.: liguei, ele aprovou a arte e pediu a versão pro Instagram" className="w-full bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-2 text-xs text-slate-200 resize-y focus:outline-none focus:border-emerald-500/50" />
              <div className="flex gap-2">
                <button onClick={() => { onToggleDone(doneNote.trim() || undefined); setConcluding(false); }} className="text-[11px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" /> Concluir</button>
                <button onClick={() => setConcluding(false)} className="text-[11px] px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-white">Cancelar</button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <button onClick={() => setEditing(true)} className="text-[11px] px-2.5 py-1 rounded-lg bg-[#1a2535] border border-[#253449] text-slate-300 hover:text-white inline-flex items-center gap-1"><Pencil className="w-3 h-3" /> Editar</button>
              <button onClick={() => (note.done ? onToggleDone() : setConcluding(true))} className="text-[11px] px-2.5 py-1 rounded-lg bg-[#1a2535] border border-[#253449] text-slate-300 hover:text-white inline-flex items-center gap-1">{note.done ? <><RotateCcw className="w-3 h-3" /> Reabrir</> : <><Check className="w-3 h-3" /> Concluir</>}</button>
            </div>
          )}

          {(note.events?.length ?? 0) > 0 && (
            <div className="border-t border-[#1e2d45] pt-2">
              <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Histórico</div>
              <ul className="space-y-0.5">
                {note.events!.map((ev) => (
                  <li key={ev.id} className="text-[11px] text-slate-400 flex gap-2">
                    <span className="text-slate-600 tabular-nums flex-shrink-0">{fmtWhen(ev.createdAt)}</span>
                    <span>
                      <span className={ev.type === "DONE" ? "text-emerald-300" : ev.type === "REOPENED" ? "text-amber-300" : "text-slate-300"}>{EVENT_LABEL[ev.type] ?? ev.type.toLowerCase()}</span>
                      {" "}{SOURCE_LABEL[ev.source] ?? ev.source}
                      {ev.detail && <span className="text-slate-500"> — {ev.detail}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {open && editing && (
        <div className="px-2.5 pb-2.5 space-y-2">
          {!note.done && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-slate-500 mr-0.5">Matriz:</span>
              {([...MATRIX_ORDER, "anotado"] as Slot[]).map((sl) => (
                <button key={sl} onClick={() => onQuick({ set: sl === "anotado" ? { inMatrix: false } : { ...QUAD_FLAGS[sl], inMatrix: true } })} title={sl === "anotado" ? ANOTADO.hint : QUAD[sl].hint} className={`text-[10px] px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${slot === sl ? (sl === "anotado" ? "border-slate-400/50 bg-slate-500/15 text-white" : QUAD[sl].cls) : "bg-[#0f1623] border-[#253449] text-slate-400 hover:text-white"}`}>
                  <SlotIcon s={sl} className="w-3 h-3" /> {slotLabel(sl)}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <select value={kind} onChange={(e) => setKind(e.target.value)} className="bg-[#161f30] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-white">
              <option value="TASK">Tarefa</option><option value="IDEA">Ideia</option><option value="NOTE">Nota</option><option value="REMINDER">Lembrete</option>
            </select>
            <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} className="flex-1 bg-[#161f30] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-slate-300" />
          </div>
          <input value={title} onChange={(e) => setTitle(e.target.value)} className="w-full bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-fuchsia-500/50" />
          <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="etiquetas separadas por vírgula: pessoal, financeiro, cliente" className="w-full bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-slate-300 placeholder-slate-600" />
          <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} placeholder="Detalhes…" className="w-full bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-2 text-xs text-slate-200 resize-y focus:outline-none focus:border-fuchsia-500/50" />
          <div className="flex gap-2">
            <button onClick={save} disabled={saving || !title.trim()} className="text-[11px] px-3 py-1.5 rounded-lg bg-fuchsia-600 hover:bg-fuchsia-500 text-white disabled:opacity-40">{saving ? "Salvando…" : "Salvar"}</button>
            <button onClick={() => setEditing(false)} className="text-[11px] px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-white">Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
