/**
 * Fluxo de status das tarefas — parte "pura" (sem banco), usada no servidor e
 * na tela. Cada status personalizado pertence a uma das 4 FASES fixas; a fase
 * é o que o resto do sistema lê (concluída, aguardando cliente, relatório…).
 */

export const PHASES = ["NOVA", "EM_PRODUCAO", "AGUARDANDO_CLIENTE", "APROVADO"] as const;
export type Phase = (typeof PHASES)[number];

export const PHASE_LABEL: Record<Phase, string> = {
  NOVA:               "A fazer",
  EM_PRODUCAO:        "Em produção",
  AGUARDANDO_CLIENTE: "Com o cliente",
  APROVADO:           "Concluída",
};

export const isPhase = (v: unknown): v is Phase => typeof v === "string" && (PHASES as readonly string[]).includes(v);

export type FlowStatus = { id: string; name: string; phase: Phase; color: string };
export type Flow = {
  id: string;
  name: string;
  statuses: FlowStatus[];
  onSendId: string | null;
  onApproveId: string | null;
  onAdjustId: string | null;
};

export const FLOW_MAX_STATUSES = 20;
export const FLOW_NAME_MAX = 40;

// Classes literais (Tailwind não enxerga classe montada por string).
export const FLOW_COLORS: Record<string, { badge: string; dot: string }> = {
  slate:   { badge: "bg-slate-500/15 text-slate-300 border-slate-500/30",       dot: "bg-slate-400" },
  sky:     { badge: "bg-sky-500/15 text-sky-300 border-sky-500/30",             dot: "bg-sky-400" },
  blue:    { badge: "bg-blue-500/15 text-blue-300 border-blue-500/30",          dot: "bg-blue-400" },
  indigo:  { badge: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",    dot: "bg-indigo-400" },
  violet:  { badge: "bg-violet-500/15 text-violet-300 border-violet-500/30",    dot: "bg-violet-400" },
  fuchsia: { badge: "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30", dot: "bg-fuchsia-400" },
  rose:    { badge: "bg-rose-500/15 text-rose-300 border-rose-500/30",          dot: "bg-rose-400" },
  orange:  { badge: "bg-orange-500/15 text-orange-300 border-orange-500/30",    dot: "bg-orange-400" },
  amber:   { badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",       dot: "bg-amber-400" },
  teal:    { badge: "bg-teal-500/15 text-teal-300 border-teal-500/30",          dot: "bg-teal-400" },
  emerald: { badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30", dot: "bg-emerald-400" },
};
export const PHASE_COLOR: Record<Phase, string> = {
  NOVA: "slate", EM_PRODUCAO: "blue", AGUARDANDO_CLIENTE: "amber", APROVADO: "emerald",
};
export const colorCls = (c: string | null | undefined) => FLOW_COLORS[c ?? ""] ?? FLOW_COLORS.slate;

/** Compara nome de status sem ligar pra maiúscula, acento, "→" vs "->" e espaços. */
export function foldStatusName(s: string): string {
  return s
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[→➔➜⇒]/g, "->")
    .replace(/\s*->\s*/g, " -> ")
    .replace(/\s+/g, " ")
    .trim();
}

function newId(): string {
  return Math.random().toString(36).slice(2, 8);
}

/** Limpa a lista vinda da tela/MCP: nomes aparados e únicos, fase e cor válidas, id estável. */
export function sanitizeFlowStatuses(raw: unknown): FlowStatus[] {
  if (typeof raw === "string" && raw.trim().startsWith("[")) {
    try { raw = JSON.parse(raw); } catch { /* segue */ }
  }
  if (!Array.isArray(raw)) return [];
  const out: FlowStatus[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of raw) {
    const o = (typeof item === "string" ? { name: item } : item) as Record<string, unknown> | null;
    if (!o || typeof o !== "object") continue;
    const name = String(o.name ?? "").replace(/\s+/g, " ").trim().slice(0, FLOW_NAME_MAX);
    if (!name || names.has(foldStatusName(name))) continue;
    const phase: Phase = isPhase(o.phase) ? o.phase : "EM_PRODUCAO";
    let id = typeof o.id === "string" && /^[a-z0-9_-]{1,24}$/i.test(o.id) ? o.id : newId();
    while (ids.has(id)) id = newId();
    const color = typeof o.color === "string" && FLOW_COLORS[o.color] ? o.color : PHASE_COLOR[phase];
    ids.add(id);
    names.add(foldStatusName(name));
    out.push({ id, name, phase, color });
    if (out.length >= FLOW_MAX_STATUSES) break;
  }
  return out;
}

/** Fluxo precisa de pelo menos um status "a fazer/em produção" e um de conclusão. */
export function flowProblem(statuses: FlowStatus[]): string | null {
  if (statuses.length < 2) return "O fluxo precisa de pelo menos 2 status.";
  if (!statuses.some((s) => s.phase === "APROVADO")) return "Marque pelo menos um status como Concluída (é o que fecha a tarefa).";
  if (!statuses.some((s) => s.phase !== "APROVADO")) return "Tenha pelo menos um status antes da conclusão.";
  return null;
}

export function readFlow(row: {
  id: string; name: string; statuses: unknown;
  onSendId?: string | null; onApproveId?: string | null; onAdjustId?: string | null;
}): Flow {
  const statuses = sanitizeFlowStatuses(row.statuses);
  const has = (id: string | null | undefined) => (id && statuses.some((s) => s.id === id) ? id : null);
  return {
    id: row.id, name: row.name, statuses,
    onSendId: has(row.onSendId), onApproveId: has(row.onApproveId), onAdjustId: has(row.onAdjustId),
  };
}

export function findStatusByName(flow: Flow, name: string): FlowStatus | null {
  const k = foldStatusName(name);
  return flow.statuses.find((s) => foldStatusName(s.name) === k) ?? null;
}

/**
 * Status personalizado que vale pra tarefa. O gravado só vale se for da MESMA
 * fase do status-base (alguém pode ter mudado só a fase por outro caminho) —
 * senão, o 1º status do fluxo naquela fase.
 */
export function effectiveFlowStatus(flow: Flow | null | undefined, flowStatus: string | null | undefined, phase: string): FlowStatus | null {
  if (!flow) return null;
  const cur = flowStatus ? flow.statuses.find((s) => s.id === flowStatus) : undefined;
  if (cur && cur.phase === phase) return cur;
  return flow.statuses.find((s) => s.phase === phase) ?? null;
}

export type FlowEvent = "send" | "approve" | "adjust";
const EVENT_PHASES: Record<FlowEvent, Phase[]> = {
  send:    ["AGUARDANDO_CLIENTE"],
  approve: ["APROVADO", "EM_PRODUCAO"], // mídias: aprovada → ainda falta agendar/publicar
  adjust:  ["EM_PRODUCAO", "NOVA"],
};
const EVENT_DEFAULT: Record<FlowEvent, Phase> = { send: "AGUARDANDO_CLIENTE", approve: "APROVADO", adjust: "EM_PRODUCAO" };

/** Fases aceitas como destino de cada movimento automático (a tela usa pra filtrar o select). */
export const eventPhases = (ev: FlowEvent) => EVENT_PHASES[ev];

/** Pra onde a tarefa vai quando envia pra aprovação / o cliente aprova / pede ajuste. */
export function flowEventTarget(flow: Flow | null | undefined, ev: FlowEvent): FlowStatus | null {
  if (!flow) return null;
  const id = ev === "send" ? flow.onSendId : ev === "approve" ? flow.onApproveId : flow.onAdjustId;
  const chosen = id ? flow.statuses.find((s) => s.id === id) : undefined;
  if (chosen && EVENT_PHASES[ev].includes(chosen.phase)) return chosen;
  return flow.statuses.find((s) => s.phase === EVENT_DEFAULT[ev]) ?? null;
}

/** Campos derivados da fase (status é a fonte única do andamento). */
export function phaseFields(phase: Phase, opts: { keepCompletedAt?: boolean } = {}) {
  return {
    status:         phase,
    done:           phase === "APROVADO",
    ...(opts.keepCompletedAt && phase === "APROVADO" ? {} : { completedAt: phase === "APROVADO" ? new Date() : null }),
    awaitingClient: phase === "AGUARDANDO_CLIENTE",
  };
}

/**
 * Fluxo de quem não escolheu nenhum: os 4 de sempre + "Aprovado" antes do
 * fim. Cliente aprovou ≠ terminou — ainda falta uma ação da equipe (publicar,
 * agendar, subir o site); "Concluído" é sempre o último.
 */
export const DEFAULT_FLOW: Flow = {
  id: "padrao",
  name: "Padrão",
  statuses: [
    { id: "afazer",   name: "A fazer",       phase: "NOVA",               color: "slate" },
    { id: "producao", name: "Em produção",   phase: "EM_PRODUCAO",        color: "blue" },
    { id: "cliente",  name: "Com o cliente", phase: "AGUARDANDO_CLIENTE", color: "amber" },
    { id: "aprovado", name: "Aprovado",      phase: "EM_PRODUCAO",        color: "teal" },
    { id: "concluido", name: "Concluído",    phase: "APROVADO",           color: "emerald" },
  ],
  onSendId: "cliente",
  onApproveId: "aprovado",
  onAdjustId: "producao",
};

/** Modelo pronto: o fluxo de gestão de mídias que a AZZ usa no ClickUp. */
export function midiasTemplate(): { name: string; statuses: FlowStatus[]; onSendId: string; onApproveId: string; onAdjustId: string } {
  const s: FlowStatus[] = [
    { id: "plan",  name: "Planejamento",               phase: "NOVA",               color: "slate" },
    { id: "arte",  name: "Criação de arte",            phase: "EM_PRODUCAO",        color: "sky" },
    { id: "rev",   name: "Revisão interna",            phase: "EM_PRODUCAO",        color: "indigo" },
    { id: "alt",   name: "Alteração",                  phase: "EM_PRODUCAO",        color: "rose" },
    { id: "envia", name: "Enviar arte para aprovação", phase: "EM_PRODUCAO",        color: "orange" },
    { id: "aguar", name: "Aguardando aprovação",       phase: "AGUARDANDO_CLIENTE", color: "amber" },
    { id: "aprov", name: "Aprovada -> agendar",        phase: "EM_PRODUCAO",        color: "teal" },
    { id: "agend", name: "Agendada",                   phase: "EM_PRODUCAO",        color: "violet" },
    { id: "impul", name: "Impulsionar",                phase: "EM_PRODUCAO",        color: "fuchsia" },
    { id: "pub",   name: "Publicada / Finalizada",     phase: "APROVADO",           color: "emerald" },
  ];
  return { name: "Gestão de mídias", statuses: s, onSendId: "aguar", onApproveId: "aprov", onAdjustId: "alt" };
}

/**
 * Status de uma lista do ClickUp → fluxo. Fechado vira Concluída; o primeiro
 * aberto vira A fazer; nome com "aguardando"/"cliente" vira Com o cliente; o
 * resto, Em produção. Dá pra ajustar na tela antes de salvar.
 */
export function flowFromClickup(list: { status: string; type: string }[]): FlowStatus[] {
  const ciclo = ["sky", "indigo", "violet", "fuchsia", "orange", "teal", "rose", "blue"];
  let i = 0;
  return sanitizeFlowStatuses(list.map((s, idx) => {
    const k = foldStatusName(s.status);
    const phase: Phase =
      s.type === "closed" || s.type === "done" ? "APROVADO"
      : idx === 0 || s.type === "open" ? "NOVA"
      : /aguard|cliente|aprovac/.test(k) && !/^aprovad/.test(k) && !/enviar/.test(k) ? "AGUARDANDO_CLIENTE"
      : "EM_PRODUCAO";
    const color = phase === "EM_PRODUCAO" ? ciclo[i++ % ciclo.length] : PHASE_COLOR[phase];
    const name = s.status.length > 2 && s.status === s.status.toUpperCase()
      ? s.status.charAt(0) + s.status.slice(1).toLowerCase() // "CRIAÇÃO DE ARTE" → "Criação de arte"
      : s.status;
    return { name, phase, color };
  }));
}
