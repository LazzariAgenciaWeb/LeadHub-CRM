"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Meu Perfil → Assistente pessoal:
 *  - MemoryCard: o que o assistente guardou sobre você (ver, editar, apagar, adicionar)
 *  - VoiceCard: voz das respostas (app + WhatsApp + resumo da manhã)
 *  - ProactiveCard: liga/desliga as sugestões e o aprendizado de rotinas
 */

type Memory = { id: string; content: string; category: string; source: string; createdAt: string; updatedAt: string };

const CATEGORIES: { id: string; label: string }[] = [
  { id: "PREFERENCIA", label: "Preferências" },
  { id: "PESSOA", label: "Pessoas" },
  { id: "EMPRESA", label: "Empresa" },
  { id: "ROTINA", label: "Rotina" },
  { id: "GERAL", label: "Geral" },
];
const SOURCE_LABEL: Record<string, string> = { APP: "pelo chat", WHATSAPP: "pelo WhatsApp", MCP: "pelo Claude", MANUAL: "digitado aqui" };

const inputCls = "bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-indigo-500/50";

export function MemoryCard() {
  const [items, setItems] = useState<Memory[] | null>(null);
  const [max, setMax] = useState(150);
  const [text, setText] = useState("");
  const [category, setCategory] = useState("GERAL");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; content: string; category: string } | null>(null);

  const load = () => fetch("/api/assistente/memorias")
    .then((r) => (r.ok ? r.json() : { items: [] }))
    .then((j: { items?: Memory[]; max?: number }) => { setItems(j.items ?? []); if (j.max) setMax(j.max); })
    .catch(() => setItems([]));
  useEffect(() => { void load(); }, []);

  async function add() {
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/assistente/memorias", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, category }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error ?? "Não consegui guardar."); return; }
      setText(""); await load();
    } finally { setBusy(false); }
  }
  async function saveEdit() {
    if (!editing || busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/assistente/memorias/${editing.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: editing.content, category: editing.category }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error ?? "Não consegui salvar."); return; }
      setEditing(null); await load();
    } finally { setBusy(false); }
  }
  async function remove(m: Memory) {
    if (!confirm(`Apagar da memória?\n\n"${m.content}"`)) return;
    await fetch(`/api/assistente/memorias/${m.id}`, { method: "DELETE" });
    setItems((list) => (list ?? []).filter((x) => x.id !== m.id));
  }

  const groups = CATEGORIES.map((c) => ({ ...c, rows: (items ?? []).filter((m) => (CATEGORIES.some((x) => x.id === m.category) ? m.category : "GERAL") === c.id) })).filter((g) => g.rows.length);

  return (
    <section className="bg-[#0f1623] border border-[#1e2d45] rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[#1e2d45]">
        <h2 className="text-white font-bold text-sm">🧠 O que o assistente sabe sobre você</h2>
        <p className="text-slate-500 text-xs mt-0.5">
          Fatos que ele guarda pra sempre e usa em toda conversa, no app e no WhatsApp: suas preferências, quem cuida do quê, como a empresa funciona.
          Ele mesmo anota quando você diz “lembra que…” ou “eu prefiro…”. Aqui você vê tudo, corrige e apaga. Tarefas e lembretes continuam no bloquinho.
        </p>
      </div>
      <div className="p-5 space-y-4">
        {items === null ? (
          <div className="text-xs text-slate-500">Carregando…</div>
        ) : items.length === 0 ? (
          <div className="text-xs text-slate-500">Nada guardado ainda. Diga ao assistente algo como <i>“lembra que eu prefiro respostas curtas”</i>, ou escreva um fato abaixo.</div>
        ) : (
          <div className="space-y-4">
            {groups.map((g) => (
              <div key={g.id} className="space-y-1.5">
                <div className="text-[10px] uppercase tracking-wide font-semibold text-slate-500">{g.label} · {g.rows.length}</div>
                {g.rows.map((m) => editing?.id === m.id ? (
                  <div key={m.id} className="space-y-2 px-3 py-2.5 rounded-lg border border-indigo-500/40 bg-[#0b111c]">
                    <textarea value={editing.content} onChange={(e) => setEditing({ ...editing, content: e.target.value })} rows={2} maxLength={400} className={`${inputCls} w-full resize-y`} />
                    <div className="flex flex-wrap items-center gap-2">
                      <select value={editing.category} onChange={(e) => setEditing({ ...editing, category: e.target.value })} className={inputCls}>
                        {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                      </select>
                      <button onClick={saveEdit} disabled={busy} className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40">Salvar</button>
                      <button onClick={() => setEditing(null)} className="text-xs px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-white">Cancelar</button>
                    </div>
                  </div>
                ) : (
                  <div key={m.id} className="flex items-start justify-between gap-3 px-3 py-2 rounded-lg border border-[#1e2d45] bg-[#0b111c]">
                    <div className="min-w-0">
                      <div className="text-white text-xs break-words">{m.content}</div>
                      <div className="text-slate-500 text-[11px] mt-0.5">{SOURCE_LABEL[m.source] ?? m.source} · {new Date(m.updatedAt).toLocaleDateString("pt-BR")}</div>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      <button onClick={() => { setErr(null); setEditing({ id: m.id, content: m.content, category: CATEGORIES.some((x) => x.id === m.category) ? m.category : "GERAL" }); }} className="text-xs px-2.5 py-1 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-white">Editar</button>
                      <button onClick={() => remove(m)} className="text-xs px-2.5 py-1 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-red-300 hover:border-red-500/40">Apagar</button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        <div className="space-y-2 pt-1 border-t border-[#1e2d45]">
          <div className="text-[11px] text-slate-500 pt-3">Adicionar um fato à mão {items ? `· ${items.length} de ${max}` : ""}</div>
          <div className="flex flex-wrap gap-2">
            <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} maxLength={400} placeholder="Ex.: Prefiro reuniões só depois das 10h." className={`${inputCls} flex-1 min-w-[220px]`} />
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
              {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
            <button onClick={add} disabled={busy || !text.trim()} className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40">{busy ? "Guardando…" : "Guardar"}</button>
          </div>
          <div className="text-[11px] text-slate-600">Não coloque senhas, chaves ou dados de cartão aqui.</div>
        </div>
        {err && <div className="text-xs px-3 py-2 rounded-lg border text-red-400 bg-red-500/10 border-red-500/20">❌ {err}</div>}
      </div>
    </section>
  );
}

type VoicePrefs = { voice: string; whatsapp: "audio" | "always" | "off"; daily: boolean };

export function VoiceCard({ whatsappLinked }: { whatsappLinked: boolean }) {
  const [prefs, setPrefs] = useState<VoicePrefs | null>(null);
  const [voices, setVoices] = useState<{ id: string; label: string }[]>([]);
  const [configured, setConfigured] = useState(true);
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    fetch("/api/assistente/voz").then(async (r) => {
      if (!r.ok) return;
      const j = await r.json();
      setPrefs(j.prefs); setVoices(j.voices ?? []); setConfigured(!!j.configured);
    }).catch(() => {});
    return () => { audioRef.current?.pause(); };
  }, []);

  async function update(patch: Partial<VoicePrefs>) {
    if (!prefs) return;
    setPrefs({ ...prefs, ...patch }); setErr(null);
    const r = await fetch("/api/assistente/voz", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (!r.ok) { setErr("Não consegui salvar."); return; }
    setPrefs((await r.json()).prefs);
    setSaved(true); setTimeout(() => setSaved(false), 1500);
  }

  async function testar() {
    if (!prefs || testing) return;
    setTesting(true); setErr(null);
    try {
      const r = await fetch("/api/assistente/falar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Oi! Esta é a voz do seu assistente no GoHub. Você tem três tarefas para hoje e uma reunião às quinze horas.", voice: prefs.voice }) });
      if (!r.ok) { setErr((await r.json().catch(() => ({}))).error ?? "Não consegui gerar o áudio."); return; }
      const url = URL.createObjectURL(await r.blob());
      audioRef.current?.pause();
      const a = new Audio(url);
      audioRef.current = a;
      a.onended = () => URL.revokeObjectURL(url);
      await a.play();
    } catch { setErr("Não consegui tocar o áudio."); } finally { setTesting(false); }
  }

  return (
    <section className="bg-[#0f1623] border border-[#1e2d45] rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[#1e2d45]">
        <h2 className="text-white font-bold text-sm">🔊 Voz do assistente</h2>
        <p className="text-slate-500 text-xs mt-0.5">
          O assistente pode responder falando. No chat do app, cada resposta tem um botão de ouvir, e quando você fala pelo microfone ele já responde em voz alta.
          Aqui você escolhe a voz e como funciona no WhatsApp.
        </p>
      </div>
      <div className="p-5 space-y-4">
        {!configured && (
          <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
            ⚠️ A voz usa a chave da OpenAI (a mesma da transcrição de áudio), e ela não está configurada. Configurações → Integrações → IA.
          </div>
        )}
        {!prefs ? (
          <div className="text-xs text-slate-500">Carregando…</div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-28 text-xs text-slate-400">Voz</span>
              <select value={prefs.voice} onChange={(e) => update({ voice: e.target.value })} className={inputCls}>
                {voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
              <button onClick={testar} disabled={testing || !configured} className="text-xs px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-300 hover:text-white disabled:opacity-40">{testing ? "Gerando…" : "▶ Ouvir exemplo"}</button>
              {saved && <span className="text-[11px] text-emerald-400">salvo</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-28 text-xs text-slate-400">No WhatsApp</span>
              <select value={prefs.whatsapp} onChange={(e) => update({ whatsapp: e.target.value as VoicePrefs["whatsapp"] })} className={inputCls}>
                <option value="audio">Responder em áudio quando eu mandar áudio</option>
                <option value="always">Responder sempre em áudio</option>
                <option value="off">Só texto</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input type="checkbox" checked={prefs.daily} onChange={(e) => update({ daily: e.target.checked })} className="accent-indigo-500" />
              Mandar o resumo da manhã também em áudio
            </label>
            <div className="text-[11px] text-slate-600">
              O texto continua indo junto com o áudio. Resposta muito longa é falada só até um trecho; o resto fica no texto.
              {!whatsappLinked && " As opções do WhatsApp valem depois que você vincular o grupo, acima."}
            </div>
          </>
        )}
        {err && <div className="text-xs px-3 py-2 rounded-lg border text-red-400 bg-red-500/10 border-red-500/20">❌ {err}</div>}
      </div>
    </section>
  );
}

type ProactivePrefs = { suggestions: boolean; learn: boolean; context?: boolean; autoResolve?: boolean };

export function ProactiveCard() {
  const [prefs, setPrefs] = useState<ProactivePrefs | null>(null);
  const [canContext, setCanContext] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/assistente/proativo").then(async (r) => { if (r.ok) { const j = await r.json(); setPrefs(j.prefs); setCanContext(!!j.canContext); } }).catch(() => {});
  }, []);

  async function update(patch: Partial<ProactivePrefs>) {
    if (!prefs) return;
    setPrefs({ ...prefs, ...patch }); setErr(null);
    const r = await fetch("/api/assistente/proativo", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (!r.ok) { setErr("Não consegui salvar."); return; }
    setPrefs((await r.json()).prefs);
    setSaved(true); setTimeout(() => setSaved(false), 1500);
  }

  return (
    <section className="bg-[#0f1623] border border-[#1e2d45] rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[#1e2d45]">
        <h2 className="text-white font-bold text-sm">💡 Sugestões e rotinas</h2>
        <p className="text-slate-500 text-xs mt-0.5">
          O assistente pode tomar a iniciativa de propor coisas, mas nunca faz nada sozinho: cada sugestão espera o seu “aprovar”, na tela do Assistente ou respondendo no WhatsApp.
          São poucas (no máximo 3 novas por dia), vêm junto do resumo da manhã e o que você dispensar não volta.
        </p>
      </div>
      <div className="p-5 space-y-3">
        {!prefs ? (
          <div className="text-xs text-slate-500">Carregando…</div>
        ) : (
          <>
            <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
              <input type="checkbox" checked={prefs.suggestions} onChange={(e) => update({ suggestions: e.target.checked })} className="mt-0.5 accent-indigo-500" />
              <span>
                <span className="text-white font-semibold block">Sugerir ações a partir da minha fila</span>
                <span className="text-slate-500">Arquivar itens parados há mais de uma semana, limpar avisos antigos de rotina, criar tarefa pra retomar uma negociação ou destravar um projeto sem próxima ação. Nunca mexe em financeiro.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
              <input type="checkbox" checked={prefs.learn} onChange={(e) => update({ learn: e.target.checked })} className="mt-0.5 accent-indigo-500" />
              <span>
                <span className="text-white font-semibold block">Aprender minhas rotinas</span>
                <span className="text-slate-500">Uma vez por semana ele relê o que você pediu a ele e, se notar um hábito ou preferência que se repete, pergunta se pode guardar na memória.</span>
              </span>
            </label>
            {canContext && (
              <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
                <input type="checkbox" checked={!!prefs.context} onChange={(e) => update({ context: e.target.checked })} className="mt-0.5 accent-indigo-500" />
                <span>
                  <span className="text-white font-semibold block">Pesquisar o contexto do que eu anoto <span className="text-[10px] font-normal px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 align-middle">em teste</span></span>
                  <span className="text-slate-500">Quando você anota algo no bloquinho, ele procura sozinho o que o GoHub já sabe (tarefas, grupos, emails, cobranças) e deixa dentro do item, em &ldquo;O que encontrei&rdquo;. Só lê: não envia mensagem, não mexe em financeiro e não manda notificação. Vale para o que for anotado a partir de agora.</span>
                </span>
              </label>
            )}
            {canContext && prefs.context && (
              <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer ml-6">
                <input type="checkbox" checked={!!prefs.autoResolve} onChange={(e) => update({ autoResolve: e.target.checked })} className="mt-0.5 accent-indigo-500" />
                <span>
                  <span className="text-white font-semibold block">Concluir sozinho quando a prova for clara</span>
                  <span className="text-slate-500">Desligado, ele só marca &ldquo;parece resolvido&rdquo; e você confirma com um toque. Ligado, conclui o item quando há prova clara e posterior à anotação (cliente aprovou, tarefa concluída, pagamento registrado). Nunca conclui sozinho o que pede uma decisão sua nem assunto de dinheiro sem pagamento registrado. Tudo aparece em &ldquo;Resolvidos hoje&rdquo;, com a prova e a opção de reabrir.</span>
                </span>
              </label>
            )}
            {saved && <div className="text-[11px] text-emerald-400">salvo</div>}
          </>
        )}
        {err && <div className="text-xs px-3 py-2 rounded-lg border text-red-400 bg-red-500/10 border-red-500/20">❌ {err}</div>}
      </div>
    </section>
  );
}
