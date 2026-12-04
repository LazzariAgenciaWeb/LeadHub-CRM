"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp, ArrowDown, Trash2, Plus } from "lucide-react";
import {
  PHASES, PHASE_LABEL, PHASE_COLOR, FLOW_COLORS, colorCls, eventPhases, midiasTemplate,
  type Flow, type FlowStatus, type FlowEvent, type Phase,
} from "@/lib/task-flow-shared";

type Servico = { id: string; name: string; isActive: boolean; flowId: string | null; etapas: number; adjustDays: number | null };
type Projeto = { id: string; name: string };
type Draft = Flow & { key: string; dirty: boolean; saving: boolean; err: string | null };

const inCls = "bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2.5 py-1.5 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-indigo-500";
const selCls = "bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500";

const rid = () => Math.random().toString(36).slice(2, 8);
const toDraft = (f: Flow): Draft => ({ ...f, key: f.id || rid(), dirty: false, saving: false, err: null });

const EVENTS: { ev: FlowEvent; field: "onSendId" | "onApproveId" | "onAdjustId"; label: string; hint: string }[] = [
  { ev: "send",    field: "onSendId",    label: "Ao enviar pra aprovação", hint: "botão “Enviar pra aprovação” da tarefa" },
  { ev: "approve", field: "onApproveId", label: "Quando o cliente aprova", hint: "pode ser um passo que ainda não conclui (ex.: Aprovada → agendar)" },
  { ev: "adjust",  field: "onAdjustId",  label: "Quando o cliente pede ajuste", hint: "ex.: Alteração" },
];

function StatusRow({
  s, i, total, onChange, onMove, onRemove,
}: {
  s: FlowStatus; i: number; total: number;
  onChange: (p: Partial<FlowStatus>) => void; onMove: (d: -1 | 1) => void; onRemove: () => void;
}) {
  return (
    <li className="flex items-center gap-2 py-1.5">
      <span className="text-slate-600 text-[11px] w-4 text-right">{i + 1}</span>
      <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${colorCls(s.color).dot}`} />
      <input
        value={s.name}
        onChange={(e) => onChange({ name: e.target.value })}
        placeholder="Nome do passo"
        maxLength={40}
        className={`${inCls} flex-1 min-w-0`}
      />
      <select
        value={s.phase}
        onChange={(e) => onChange({ phase: e.target.value as Phase, color: s.color === PHASE_COLOR[s.phase] ? PHASE_COLOR[e.target.value as Phase] : s.color })}
        title="Fase: o que o cliente e os relatórios enxergam"
        className={selCls}
      >
        {PHASES.map((p) => <option key={p} value={p}>{PHASE_LABEL[p]}</option>)}
      </select>
      <span className="flex items-center gap-0.5" title="Cor">
        {Object.keys(FLOW_COLORS).map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onChange({ color: c })}
            aria-label={`Cor ${c}`}
            className={`w-3.5 h-3.5 rounded-full ${FLOW_COLORS[c].dot} ${s.color === c ? "ring-2 ring-white/70" : "opacity-50 hover:opacity-100"}`}
          />
        ))}
      </span>
      <button type="button" onClick={() => onMove(-1)} disabled={i === 0} className="text-slate-500 hover:text-white disabled:opacity-20" aria-label="Subir"><ArrowUp className="w-3.5 h-3.5" /></button>
      <button type="button" onClick={() => onMove(1)} disabled={i === total - 1} className="text-slate-500 hover:text-white disabled:opacity-20" aria-label="Descer"><ArrowDown className="w-3.5 h-3.5" /></button>
      <button type="button" onClick={onRemove} className="text-slate-600 hover:text-red-400" aria-label="Tirar passo"><Trash2 className="w-3.5 h-3.5" /></button>
    </li>
  );
}

function FlowCard({ d, onChange, onSaved, onRemoved }: {
  d: Draft;
  onChange: (p: Partial<Draft>) => void;
  onSaved: (f: Flow) => void;
  onRemoved: () => void;
}) {
  const novo = !d.id;
  const setStatuses = (statuses: FlowStatus[]) => onChange({ statuses, dirty: true, err: null });

  function move(i: number, dir: -1 | 1) {
    const list = [...d.statuses];
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    setStatuses(list);
  }

  async function save() {
    onChange({ saving: true, err: null });
    const res = await fetch(novo ? "/api/projetos/fluxos" : `/api/projetos/fluxos/${d.id}`, {
      method:  novo ? "POST" : "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({
        name: d.name, statuses: d.statuses.filter((s) => s.name.trim()),
        onSendId: d.onSendId, onApproveId: d.onApproveId, onAdjustId: d.onAdjustId,
      }),
    }).catch(() => null);
    const j = await res?.json().catch(() => null);
    if (!res?.ok) { onChange({ saving: false, err: j?.error ?? "Não foi possível salvar." }); return; }
    onSaved(j as Flow);
  }

  async function remove() {
    if (novo) { onRemoved(); return; }
    if (!confirm(`Apagar o fluxo "${d.name}"? Os serviços e etapas que usam ele voltam pros 4 status padrão (as tarefas não se perdem).`)) return;
    const res = await fetch(`/api/projetos/fluxos/${d.id}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) onRemoved();
    else onChange({ err: "Não foi possível apagar." });
  }

  return (
    <section className="bg-[#0f1729] border border-[#1e2d45] rounded-xl p-4 mb-4">
      <div className="flex items-center gap-2 mb-3">
        <input
          value={d.name}
          onChange={(e) => onChange({ name: e.target.value, dirty: true })}
          placeholder="Nome do fluxo (ex.: Gestão de mídias)"
          className={`${inCls} flex-1 font-semibold`}
        />
        <button type="button" onClick={remove} className="text-slate-500 hover:text-red-400 text-xs px-2">{novo ? "Descartar" : "Apagar"}</button>
      </div>

      {/* Prévia da trilha, como aparece na tarefa */}
      <div className="flex flex-wrap gap-1 mb-3">
        {d.statuses.filter((s) => s.name.trim()).map((s) => (
          <span key={s.id} className={`text-[10px] font-semibold rounded-full border px-2 py-0.5 ${colorCls(s.color).badge}`}>{s.name}</span>
        ))}
      </div>

      <ul className="mb-2">
        {d.statuses.map((s, i) => (
          <StatusRow
            key={s.id}
            s={s} i={i} total={d.statuses.length}
            onChange={(p) => setStatuses(d.statuses.map((x) => (x.id === s.id ? { ...x, ...p } : x)))}
            onMove={(dir) => move(i, dir)}
            onRemove={() => setStatuses(d.statuses.filter((x) => x.id !== s.id))}
          />
        ))}
      </ul>
      <button
        type="button"
        onClick={() => setStatuses([...d.statuses, { id: rid(), name: "", phase: "EM_PRODUCAO", color: PHASE_COLOR.EM_PRODUCAO }])}
        disabled={d.statuses.length >= 20}
        className="text-indigo-300 hover:text-indigo-200 text-xs flex items-center gap-1 mb-4 disabled:opacity-40"
      >
        <Plus className="w-3.5 h-3.5" /> Adicionar passo
      </button>

      <div className="border-t border-[#1e2d45] pt-3 grid gap-2">
        <p className="text-slate-500 text-xs">Movimentos automáticos do link de aprovação:</p>
        {EVENTS.map(({ ev, field, label, hint }) => {
          const opts = d.statuses.filter((s) => s.name.trim() && eventPhases(ev).includes(s.phase));
          return (
            <label key={ev} className="flex items-center gap-2 text-xs">
              <span className="text-slate-300 w-52 shrink-0">{label}</span>
              <select
                value={d[field] ?? ""}
                onChange={(e) => onChange({ [field]: e.target.value || null, dirty: true } as Partial<Draft>)}
                className={selCls}
              >
                <option value="">Automático (1º da fase)</option>
                {opts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <span className="text-slate-600 truncate">{hint}</span>
            </label>
          );
        })}
      </div>

      <div className="flex items-center gap-3 mt-4">
        <button
          type="button"
          onClick={save}
          disabled={d.saving || (!d.dirty && !novo)}
          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm"
        >
          {d.saving ? "Salvando…" : novo ? "Criar fluxo" : "Salvar"}
        </button>
        {d.dirty && !d.saving && !novo && <span className="text-amber-300 text-xs">alterações não salvas</span>}
        {d.err && <span className="text-red-400 text-xs">{d.err}</span>}
      </div>
    </section>
  );
}

export default function FluxosEditor({ initialFlows, servicos, projetos }: {
  initialFlows: Flow[]; servicos: Servico[]; projetos: Projeto[];
}) {
  const router = useRouter();
  const [drafts, setDrafts] = useState<Draft[]>(initialFlows.map(toDraft));
  const [svcFlow, setSvcFlow] = useState<Record<string, string | null>>(Object.fromEntries(servicos.map((s) => [s.id, s.flowId])));
  const [svcMsg, setSvcMsg] = useState<Record<string, string>>({});
  const [svcDays, setSvcDays] = useState<Record<string, string>>(
    Object.fromEntries(servicos.map((s) => [s.id, s.adjustDays === null ? "" : String(s.adjustDays)])),
  );
  async function setDias(serviceId: string, raw: string) {
    const v = raw.trim() === "" ? null : Number(raw);
    setSvcMsg((m) => ({ ...m, [serviceId]: "salvando…" }));
    const res = await fetch("/api/projetos/fluxos/servico", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId, adjustDays: v }),
    }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setSvcMsg((m) => ({ ...m, [serviceId]: res?.ok ? "salvo" : d?.error ?? "não salvou" }));
    if (res?.ok) setTimeout(() => setSvcMsg((m) => ({ ...m, [serviceId]: "" })), 1500);
  }
  const [cuProject, setCuProject] = useState("");
  const [cuBusy, setCuBusy] = useState(false);
  const [cuErr, setCuErr] = useState<string | null>(null);

  const patch = (key: string, p: Partial<Draft>) => setDrafts((all) => all.map((d) => (d.key === key ? { ...d, ...p } : d)));
  const addDraft = (f: Omit<Flow, "id">) => setDrafts((all) => [...all, { ...toDraft({ id: "", ...f }), dirty: true }]);

  async function fromClickup() {
    if (!cuProject) return;
    setCuBusy(true); setCuErr(null);
    const res = await fetch(`/api/projetos/fluxos/clickup?projectId=${encodeURIComponent(cuProject)}`).catch(() => null);
    const j = await res?.json().catch(() => null);
    setCuBusy(false);
    if (!res?.ok) { setCuErr(j?.error ?? "Não consegui ler o ClickUp."); return; }
    addDraft({ name: `Fluxo de ${j.name}`, statuses: j.statuses, onSendId: null, onApproveId: null, onAdjustId: null });
  }

  async function setServico(serviceId: string, flowId: string | null) {
    const antes = svcFlow[serviceId] ?? null;
    setSvcFlow((m) => ({ ...m, [serviceId]: flowId }));
    setSvcMsg((m) => ({ ...m, [serviceId]: "salvando…" }));
    const res = await fetch("/api/projetos/fluxos/servico", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId, flowId }),
    }).catch(() => null);
    if (res?.ok) {
      setSvcMsg((m) => ({ ...m, [serviceId]: "salvo" }));
      setTimeout(() => setSvcMsg((m) => ({ ...m, [serviceId]: "" })), 1500);
    } else {
      setSvcFlow((m) => ({ ...m, [serviceId]: antes }));
      setSvcMsg((m) => ({ ...m, [serviceId]: "não salvou" }));
    }
  }

  const salvos = drafts.filter((d) => d.id);

  return (
    <div>
      {drafts.map((d) => (
        <FlowCard
          key={d.key}
          d={d}
          onChange={(p) => patch(d.key, p)}
          onSaved={(f) => { patch(d.key, { ...f, dirty: false, saving: false, err: null }); router.refresh(); }}
          onRemoved={() => {
            setDrafts((all) => all.filter((x) => x.key !== d.key));
            if (d.id) setSvcFlow((m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v === d.id ? null : v])));
          }}
        />
      ))}

      <section className="bg-[#0a0f1a] border border-dashed border-[#1e2d45] rounded-xl p-4 mb-8">
        <p className="text-slate-300 text-sm font-semibold mb-3">Novo fluxo</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => addDraft(midiasTemplate())} className="px-3 py-1.5 rounded-lg bg-[#1e2d45] hover:bg-[#26385a] text-slate-200 text-xs">
            Modelo: Gestão de mídias
          </button>
          <button
            type="button"
            onClick={() => addDraft({
              name: "", onSendId: null, onApproveId: null, onAdjustId: null,
              statuses: [
                { id: rid(), name: "A fazer", phase: "NOVA", color: "slate" },
                { id: rid(), name: "Em produção", phase: "EM_PRODUCAO", color: "blue" },
                { id: rid(), name: "Concluída", phase: "APROVADO", color: "emerald" },
              ],
            })}
            className="px-3 py-1.5 rounded-lg bg-[#1e2d45] hover:bg-[#26385a] text-slate-200 text-xs"
          >
            Em branco
          </button>
          {projetos.length > 0 && (
            <span className="flex items-center gap-2 ml-2">
              <span className="text-slate-500 text-xs">ou copiar os status do ClickUp de</span>
              <select value={cuProject} onChange={(e) => setCuProject(e.target.value)} className={`${selCls} max-w-64`}>
                <option value="">escolha um projeto…</option>
                {projetos.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button type="button" onClick={fromClickup} disabled={!cuProject || cuBusy} className="px-3 py-1.5 rounded-lg bg-[#1e2d45] hover:bg-[#26385a] disabled:opacity-40 text-slate-200 text-xs">
                {cuBusy ? "Lendo…" : "Copiar"}
              </button>
            </span>
          )}
        </div>
        {cuErr && <p className="text-red-400 text-xs mt-2">{cuErr}</p>}
      </section>

      <section>
        <h2 className="text-slate-200 font-semibold text-sm">Fluxo de cada serviço</h2>
        <p className="text-slate-500 text-xs mb-2">
          Toda etapa do serviço usa este fluxo, inclusive as que já existem. Os dias úteis por peça alterada empurram o prazo da tarefa
          quando o cliente pede ajuste (vazio = 2; dá pra mudar o prazo à mão na tarefa a qualquer momento). As tarefas antigas entram no 1º passo da fase em que estão
          (e, ligadas ao ClickUp, pegam o status de lá na próxima sincronização).
        </p>
        {servicos.length === 0 ? (
          <p className="text-slate-500 text-sm">Nenhum serviço cadastrado (Configurações → Serviços).</p>
        ) : (
          <ul className="bg-[#0f1729] border border-[#1e2d45] rounded-xl">
            {servicos.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-3 py-2 border-b border-[#1e2d45] last:border-0">
                <span className="flex-1 min-w-0">
                  <span className={`text-sm ${s.isActive ? "text-slate-200" : "text-slate-500"}`}>{s.name}</span>
                  <span className="text-slate-600 text-xs ml-2">{s.etapas} etapa{s.etapas === 1 ? "" : "s"}</span>
                </span>
                <span className="text-[11px] w-16 text-right text-slate-500">{svcMsg[s.id]}</span>
                <label
                  className="flex items-center gap-1 text-[11px] text-slate-500"
                  title="Quantos dias úteis o prazo da tarefa anda por arte/texto que o cliente pede pra alterar. Vazio = 2. Zero = não mexe no prazo."
                >
                  +
                  <input
                    type="number" min={0} max={30} inputMode="numeric" placeholder="2"
                    value={svcDays[s.id] ?? ""}
                    onChange={(e) => setSvcDays((m) => ({ ...m, [s.id]: e.target.value }))}
                    onBlur={(e) => {
                      const atual = s.adjustDays === null ? "" : String(s.adjustDays);
                      if (e.target.value !== atual) void setDias(s.id, e.target.value);
                    }}
                    className={`${selCls} w-12 text-center`}
                  />
                  dias úteis/peça alterada
                </label>
                <select
                  value={svcFlow[s.id] ?? ""}
                  onChange={(e) => setServico(s.id, e.target.value || null)}
                  className={selCls}
                >
                  <option value="">4 status padrão</option>
                  {salvos.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
