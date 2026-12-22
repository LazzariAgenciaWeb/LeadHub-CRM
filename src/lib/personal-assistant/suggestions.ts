import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import type { FilaDoDia } from "@/lib/assistant-tools/fila";
import type { ToolChannel } from "@/lib/assistant-tools/types";

/**
 * Proativo com aprovação: o assistente olha a fila uma vez por dia e PROPÕE
 * ações já prontas (ferramenta + entrada). Nada roda sozinho — só quando o
 * usuário aprova, no card do app ou respondendo "aprovar 1" no WhatsApp/chat.
 *
 * Princípios (o usuário já desistiu de olhar avisos por excesso):
 *  - poucas: no máximo MAX_NEW_PER_DAY novas por dia e MAX_PENDING abertas;
 *  - nunca repete: `dedupeKey` é único por usuário, então o que foi dispensado
 *    não volta (as chaves de follow-up/projeto levam semana/mês pra poder
 *    reaparecer depois de um tempo, se o problema continuar);
 *  - nunca dinheiro: só ferramentas da lista SUGGESTABLE_TOOLS;
 *  - vão JUNTO do resumo da manhã, não em mensagem separada.
 *
 * As rotinas aprendidas das conversas (routines.ts) entram aqui como
 * sugestões do tipo MEMORIA: "Percebi que… Guardo na memória?".
 */

export const MAX_NEW_PER_DAY = 3;
export const MAX_PENDING = 5;
const EXPIRE_DAYS = 7;
const STALE_ROUTINE_DAYS = 14;
const STALE_ROUTINE_MIN = 5;
const ARCHIVE_CAP = 20;

/** Só o que é reversível ou inofensivo. Financeiro e exclusão ficam de fora. */
export const SUGGESTABLE_TOOLS = ["arquivar_itens", "adiar_itens", "criar_tarefa_lead", "criar_tarefa_projeto", "lembrar_fato"] as const;

/** Marcador de data resolvido na hora de aprovar (a sugestão pode ficar dias parada). */
/**
 * Propostas que nascem dentro de um item do bloquinho ("O que encontrei").
 * Ficam no próprio item: não entram no cartão de sugestões nem no resumo da manhã.
 * Rascunho de email só deixa o texto na gaveta — não envia.
 */
export const CONTEXT_KIND = "CONTEXTO";
export const CONTEXT_TOOLS = ["criar_tarefa_projeto", "criar_rascunho_email"] as const;

export const NEXT_WORKDAY_9H = "@proximo_dia_util_9h";

export type SuggestionKind = "ACAO" | "MEMORIA";
export interface SuggestionCandidate {
  kind: SuggestionKind;
  title: string;
  detail?: string;
  tool: (typeof SUGGESTABLE_TOOLS)[number];
  input: Record<string, unknown>;
  dedupeKey: string;
}

// ── Preferências (por usuário) ───────────────────────────────────────────────

export interface ProactivePrefs {
  /** Sugestões de ação a partir da fila. */
  suggestions: boolean;
  /** Aprender rotinas das conversas (1x por semana). */
  learn: boolean;
  /** Pesquisar sozinho o contexto de cada item anotado no bloquinho (context.ts). Em teste: nasce desligado. */
  context: boolean;
  /** Concluir o item sozinho quando a prova for clara (senão, só "parece resolvido" com 1 toque). Nasce desligado. */
  autoResolve: boolean;
}
export const DEFAULT_PROACTIVE_PREFS: ProactivePrefs = { suggestions: true, learn: true, context: false, autoResolve: false };
/** Desde quando a pesquisa de contexto está ligada — itens mais antigos não entram sozinhos. */
export const contextSinceKey = (userId: string) => `assistant_context_since:${userId}`;
const prefsKey = (userId: string) => `assistant_proactive:${userId}`;

export function cleanProactivePrefs(input: unknown, base: ProactivePrefs = DEFAULT_PROACTIVE_PREFS): ProactivePrefs {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    suggestions: typeof raw.suggestions === "boolean" ? raw.suggestions : base.suggestions,
    learn: typeof raw.learn === "boolean" ? raw.learn : base.learn,
    context: typeof raw.context === "boolean" ? raw.context : base.context,
    autoResolve: typeof raw.autoResolve === "boolean" ? raw.autoResolve : base.autoResolve,
  };
}
export async function getProactivePrefs(userId: string): Promise<ProactivePrefs> {
  const row = await prisma.setting.findUnique({ where: { key: prefsKey(userId) } });
  if (!row) return DEFAULT_PROACTIVE_PREFS;
  try { return cleanProactivePrefs(JSON.parse(row.value)); } catch { return DEFAULT_PROACTIVE_PREFS; }
}
export async function setProactivePrefs(userId: string, patch: unknown): Promise<ProactivePrefs> {
  const prev = await getProactivePrefs(userId);
  const next = cleanProactivePrefs(patch, prev);
  if (next.context && !prev.context) {
    const since = new Date().toISOString();
    await prisma.setting.upsert({ where: { key: contextSinceKey(userId) }, update: { value: since }, create: { key: contextSinceKey(userId), value: since } });
  }
  const value = JSON.stringify(next);
  await prisma.setting.upsert({ where: { key: prefsKey(userId) }, update: { value }, create: { key: prefsKey(userId), value } });
  return next;
}

// ── Regras (puras) ───────────────────────────────────────────────────────────

const hashIds = (ids: string[]) => createHash("sha1").update([...ids].sort().join(",")).digest("hex").slice(0, 16);
const listTitles = (titles: string[], max = 5) => titles.slice(0, max).map((t) => `• ${t}`).join("\n") + (titles.length > max ? `\n…e mais ${titles.length - max}` : "");

/** "2026-W51" — pra uma sugestão poder voltar na semana seguinte. */
export function weekKey(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)).padStart(2, "0")}`;
}
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

/**
 * Candidatas a partir da fila, em ordem de utilidade. Não consulta o banco:
 * recebe o que precisa (testável).
 *  - `staleRoutine`: itens de rotina (Entrada) abertos há mais de 14 dias.
 *  - `leadsWithOpenTask`: leads que já têm tarefa aberta (não sugerir outra).
 */
export function buildCandidates(args: {
  fila: FilaDoDia;
  staleRoutine: { id: string; title: string }[];
  leadsWithOpenTask: Set<string>;
  now: Date;
}): SuggestionCandidate[] {
  const { fila, staleRoutine, leadsWithOpenTask, now } = args;
  const out: SuggestionCandidate[] = [];

  // 1. Itens do bloquinho com prazo vencido há mais de 7 dias.
  const parados = fila.atrasadosAntigos.filter((i) => i.kind === "pessoal" || i.kind === "lembrete").slice(0, ARCHIVE_CAP);
  if (parados.length) {
    const n = parados.length;
    out.push({
      kind: "ACAO",
      title: n === 1 ? `Arquivar "${parados[0].title}", parado há mais de uma semana` : `Arquivar ${n} itens do bloquinho parados há mais de uma semana`,
      detail: `${listTitles(parados.map((i) => i.title))}\n\nFicam guardados e dá pra desarquivar.`,
      tool: "arquivar_itens",
      input: { ids: parados.map((i) => i.id) },
      dedupeKey: `parados:${hashIds(parados.map((i) => i.id))}`,
    });
  }

  // 2. Entrada (rotinas) acumulando há mais de 14 dias.
  if (staleRoutine.length >= STALE_ROUTINE_MIN) {
    const rows = staleRoutine.slice(0, ARCHIVE_CAP);
    out.push({
      kind: "ACAO",
      title: `Arquivar ${rows.length} avisos de rotina da Entrada com mais de ${STALE_ROUTINE_DAYS} dias`,
      detail: `${listTitles(rows.map((r) => r.title))}\n\nFicam guardados e dá pra desarquivar.`,
      tool: "arquivar_itens",
      input: { ids: rows.map((r) => r.id) },
      dedupeKey: `entrada:${hashIds(rows.map((r) => r.id))}`,
    });
  }

  // 3. Negociação pra retomar sem nenhuma tarefa aberta (no máximo 2).
  const semTarefa = fila.followUps.filter((i) => i.leadId && !leadsWithOpenTask.has(i.leadId)).slice(0, 2);
  for (const f of semTarefa) {
    const nome = f.title.replace(/^Retornar para /, "").replace(/ esfriando.*$/, "");
    out.push({
      kind: "ACAO",
      title: `Criar tarefa pra retomar contato com ${nome}`,
      detail: `${f.tag ?? "Lead"} sem nenhuma tarefa aberta. A tarefa fica com você, pro próximo dia útil às 9h.`,
      tool: "criar_tarefa_lead",
      input: { leadId: f.leadId!, title: `Retomar contato com ${nome}`, dueAt: NEXT_WORKDAY_9H },
      dedupeKey: `followup:${f.leadId}:${weekKey(now)}`,
    });
  }

  // 4. Projeto ativo sem próxima ação (1 por vez).
  const parado = fila.semProximaAcao[0];
  if (parado) {
    out.push({
      kind: "ACAO",
      title: `Criar tarefa "Definir próximo passo" no projeto ${parado.title}`,
      detail: `${parado.sub ?? "Projeto ativo sem tarefa aberta."}\nA tarefa fica com você, pro próximo dia útil.`,
      tool: "criar_tarefa_projeto",
      input: { projetoId: parado.id, title: "Definir próximo passo", dueDate: NEXT_WORKDAY_9H },
      dedupeKey: `projeto:${parado.id}:${monthKey(now)}`,
    });
  }

  return out;
}

/** Próximo dia útil às 9h (horário de Brasília), em ISO com offset. */
export function nextWorkday9h(now: Date = new Date()): string {
  const local = new Date(now.getTime() - 3 * 3_600_000); // relógio de Brasília em campos UTC
  do { local.setUTCDate(local.getUTCDate() + 1); } while (local.getUTCDay() === 0 || local.getUTCDay() === 6);
  return `${local.toISOString().slice(0, 10)}T09:00:00-03:00`;
}

/** Troca os marcadores de data pela data real, na hora de executar. */
export function resolveInput(input: Record<string, unknown>, now: Date = new Date()): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) out[k] = v === NEXT_WORKDAY_9H ? nextWorkday9h(now) : v;
  return out;
}

// ── Banco ────────────────────────────────────────────────────────────────────

export type SuggestionRow = { id: string; kind: string; title: string; detail: string | null; tool: string; createdAt: Date };

export async function listPendingSuggestions(userId: string): Promise<SuggestionRow[]> {
  return prisma.assistantSuggestion.findMany({
    where: { userId, status: "PENDING", kind: { not: CONTEXT_KIND } },
    orderBy: { createdAt: "asc" },
    take: MAX_PENDING,
    select: { id: true, kind: true, title: true, detail: true, tool: true, createdAt: true },
  });
}

/**
 * Grava candidatas respeitando os tetos. Devolve quantas entraram.
 * `dedupeKey` repetida (inclusive de sugestão já dispensada) é ignorada.
 */
export async function storeCandidates(userId: string, candidates: SuggestionCandidate[], maxNew = MAX_NEW_PER_DAY): Promise<number> {
  if (!candidates.length) return 0;
  const pending = await prisma.assistantSuggestion.count({ where: { userId, status: "PENDING", kind: { not: CONTEXT_KIND } } });
  let room = Math.min(maxNew, MAX_PENDING - pending);
  if (room <= 0) return 0;
  const known = new Set(
    (await prisma.assistantSuggestion.findMany({ where: { userId, dedupeKey: { in: candidates.map((c) => c.dedupeKey) } }, select: { dedupeKey: true } })).map((r) => r.dedupeKey),
  );
  let created = 0;
  for (const c of candidates) {
    if (room <= 0) break;
    if (known.has(c.dedupeKey) || !(SUGGESTABLE_TOOLS as readonly string[]).includes(c.tool)) continue;
    try {
      await prisma.assistantSuggestion.create({ data: { userId, kind: c.kind, title: c.title.slice(0, 200), detail: c.detail ?? null, tool: c.tool, input: c.input as object, dedupeKey: c.dedupeKey } });
      known.add(c.dedupeKey); created++; room--;
    } catch (e) {
      console.error("[assistente/sugestoes] gravar:", e); // corrida no unique: ignora
    }
  }
  return created;
}

const genKey = (userId: string) => `assistant_sugg_day:${userId}`;
const localDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.SYSTEM_TIMEZONE || "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/**
 * Uma vez por dia por usuário: vence as antigas e gera as novas a partir da
 * fila. Chamado antes do resumo da manhã e ao abrir a tela do assistente.
 * Recebe a fila pronta quando quem chama já montou (o resumo), pra não refazer.
 */
export async function ensureDailySuggestions(args: { userId: string; companyId: string; isManager: boolean; fila?: FilaDoDia }): Promise<{ created: number }> {
  const { userId, companyId } = args;
  const today = localDay();
  const last = await prisma.setting.findUnique({ where: { key: genKey(userId) } });
  if (last?.value === today) return { created: 0 };
  await prisma.setting.upsert({ where: { key: genKey(userId) }, update: { value: today }, create: { key: genKey(userId), value: today } });

  const now = new Date();
  await prisma.assistantSuggestion.updateMany({
    where: { userId, status: "PENDING", kind: { not: CONTEXT_KIND }, createdAt: { lt: new Date(now.getTime() - EXPIRE_DAYS * 86_400_000) } },
    data: { status: "EXPIRED", resolvedAt: now },
  });
  if (!(await getProactivePrefs(userId)).suggestions) return { created: 0 };

  const fila = args.fila ?? (await (await import("@/lib/assistant-tools/registry")).buildFilaDoDia({ userId, companyId, isManager: args.isManager }));
  const leadIds = fila.followUps.map((i) => i.leadId).filter((x): x is string => !!x);
  const [staleRoutine, openTasks] = await Promise.all([
    prisma.assistantNote.findMany({
      where: { userId, done: false, archivedAt: null, delegatedTicketId: null, delegatedAt: null, source: { in: ["MCP", "WEBHOOK"] }, createdAt: { lt: new Date(now.getTime() - STALE_ROUTINE_DAYS * 86_400_000) } },
      select: { id: true, title: true },
      orderBy: { createdAt: "asc" },
      take: ARCHIVE_CAP,
    }),
    leadIds.length ? prisma.task.findMany({ where: { companyId, done: false, leadId: { in: leadIds } }, select: { leadId: true } }) : Promise.resolve([]),
  ]);
  const candidates = buildCandidates({ fila, staleRoutine, leadsWithOpenTask: new Set(openTasks.map((t) => t.leadId).filter((x): x is string => !!x)), now });
  return { created: await storeCandidates(userId, candidates) };
}

export type ResolveResult = { ok: true; message: string; link?: string } | { ok: false; error: string };

/** Aprova: executa a ferramenta guardada, em nome do usuário. */
export async function approveSuggestion(userId: string, id: string, channel: ToolChannel): Promise<ResolveResult> {
  const s = await prisma.assistantSuggestion.findFirst({ where: { id, userId } });
  if (!s) return { ok: false, error: "Sugestão não encontrada." };
  if (s.status !== "PENDING") return { ok: false, error: "Essa sugestão já foi resolvida." };
  const allowed: readonly string[] = s.kind === CONTEXT_KIND ? CONTEXT_TOOLS : SUGGESTABLE_TOOLS;
  if (!allowed.includes(s.tool)) return { ok: false, error: "Essa sugestão não pode ser executada." };
  // Trava antes de executar: dois cliques não rodam a ação duas vezes.
  const lock = await prisma.assistantSuggestion.updateMany({ where: { id, status: "PENDING" }, data: { status: "APPROVED", resolvedAt: new Date() } });
  if (!lock.count) return { ok: false, error: "Essa sugestão já foi resolvida." };

  const { runToolDirect } = await import("./engine");
  const r = await runToolDirect(userId, channel, s.tool, resolveInput((s.input ?? {}) as Record<string, unknown>));
  await prisma.assistantSuggestion.update({ where: { id }, data: { status: r.ok ? "APPROVED" : "FAILED", result: (r.ok ? r.message : r.error).slice(0, 2000) } });
  return r.ok ? { ok: true, message: r.message, link: r.link } : { ok: false, error: r.error };
}

export async function dismissSuggestion(userId: string, id: string): Promise<ResolveResult> {
  const n = await prisma.assistantSuggestion.updateMany({ where: { id, userId, status: "PENDING" }, data: { status: "DISMISSED", resolvedAt: new Date() } });
  return n.count ? { ok: true, message: "Sugestão dispensada. Não sugiro isso de novo." } : { ok: false, error: "Sugestão não encontrada ou já resolvida." };
}

// ── Texto ────────────────────────────────────────────────────────────────────

/** Bloco do resumo da manhã no WhatsApp. */
export function formatSuggestionsBlock(rows: { title: string }[]): string | null {
  if (!rows.length) return null;
  return `*💡 Sugestões* (só faço se você aprovar)\n${rows.map((r, i) => `${i + 1}. ${r.title}`).join("\n")}\n_Responda "aprovar 1", "dispensar 2" ou "aprovar todas"._`;
}

/** Bloco do prompt: deixa o modelo resolver "aprovar 1" / "pode" / "não precisa". */
export function suggestionsPromptBlock(rows: { id: string; title: string }[]): string {
  if (!rows.length) return "";
  return [
    "SUGESTÕES SUAS ESPERANDO APROVAÇÃO (você propôs; nada foi feito ainda):",
    ...rows.map((r, i) => `${i + 1}. ${r.title} (id=${r.id})`),
    'Se o usuário aprovar ("aprovar 1", "pode", "sim, arquiva") chame aprovar_sugestao com o id; se recusar ("dispensar 2", "não precisa") chame dispensar_sugestao. "Todas" = uma chamada por sugestão. Não execute a ação por outra ferramenta e não fale das sugestões se ele não tocar no assunto.',
  ].join("\n");
}
