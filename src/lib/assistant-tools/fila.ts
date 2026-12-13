import { prisma } from "@/lib/prisma";
import { getCalendarData, resolveContactNames } from "@/lib/calendar-data";
import { endOfTodayInSystemTZ } from "@/lib/datetime";
import { billedServiceIds } from "@/lib/invoice-split";
import { type ToolDef, ok, appUrl, fmtDateTime, fmtDate } from "./types";
import { capFila } from "./fila-cap";
import { pedidosFinanceiroWhatsapp } from "./financeiro-whatsapp";
export { capFila, FILA_MAX, FILA_BLOCKS, type FilaBlock } from "./fila-cap";

/**
 * Fila do dia — a "próxima ação" de tudo que está vivo. Fonte única usada
 * pela ferramenta `fila_do_dia`, pela home do Assistente e pelo resumo das 8h
 * no WhatsApp. Não é painel: cada bloco é uma lista de coisas pra FAZER.
 */

export interface FilaItem {
  id: string;
  kind: "whatsapp" | "chamado" | "tarefa" | "followup" | "lembrete" | "pessoal" | "projeto_parado" | "financeiro";
  title: string;
  sub?: string;
  when?: Date | null;
  overdue?: boolean;
  link?: string;
  /** Matriz de Eisenhower (itens do bloquinho; os demais recebem um default). */
  quadrant?: "fazer" | "agendar" | "delegar" | "eliminar";
  /** id da AssistantNote, quando o item é do bloquinho (ações rápidas na UI). */
  noteId?: string;
  fromRoutine?: boolean;
  /** Negociações: Oportunidade vem antes de Lead (etiqueta na UI). */
  tag?: "Oportunidade" | "Lead";
  /** Ações rápidas na fila: finalizar conversa (whatsapp) / excluir lead (followup). */
  conversationId?: string;
  leadId?: string;
  /** Tarefa de projeto: pode ser arrastada pra matriz (vira item que a acompanha). */
  projectTaskId?: string;
}

export interface FilaDoDia {
  esperandoPorMim: FilaItem[];   // WhatsApp sem resposta + chamados meus
  hoje: FilaItem[];              // tarefas (lead/projeto/pessoal) e lembretes com prazo até hoje (atraso ≤ 7 dias)
  atrasadosAntigos: FilaItem[];  // prazo vencido há mais de 7 dias — pra triagem, não pra "hoje"
  followUps: FilaItem[];         // "Negociações": oportunidades primeiro, depois leads (retorno vencido ou esfriando)
  semProximaAcao: FilaItem[];    // projetos ativos sem tarefa aberta
  financeiro: FilaItem[];        // atrasadas + a faturar
  bloquinho: FilaItem[];         // tarefas pessoais sem data + ideias recentes
  /** Itens de rotina abertos na Entrada: não entram na fila, só "N pra triar". */
  entradaCount: number;
  generatedAt: string;
}

const STALE_PROJECT_DAYS = 7;

// Links seguem as convenções do resto do app: inbox abre por telefone
// (`?abrir=`), lead abre na página do SEU pipeline (`?lead=`).
const PIPELINE_HREF: Record<string, string> = { PROSPECCAO: "/crm/prospeccao", LEADS: "/crm/leads", OPORTUNIDADES: "/crm/oportunidades" };
function leadHref(l: { id: string; pipeline?: string | null }): string {
  return appUrl(`${PIPELINE_HREF[l.pipeline ?? ""] ?? "/crm/leads"}?lead=${l.id}`);
}
function convHref(phone: string): string {
  return appUrl(`/whatsapp?abrir=${encodeURIComponent(phone)}`);
}
function fmtPhone(p: string): string {
  const d = p.replace(/\D/g, "");
  if (d.length === 13 && d.startsWith("55")) return `(${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.length === 12 && d.startsWith("55")) return `(${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`;
  return p.includes("@g.us") ? "Grupo" : p;
}

export async function buildFilaDoDia(params: { userId: string; companyId: string; isManager: boolean }): Promise<FilaDoDia> {
  const { userId, companyId, isManager } = params;
  const now = new Date();
  const todayEnd = endOfTodayInSystemTZ(now);
  const staleCut = new Date(now); staleCut.setDate(staleCut.getDate() - STALE_PROJECT_DAYS);
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  const setores = await prisma.setorUser.findMany({ where: { userId }, select: { setorId: true } });
  const userSetorIds = setores.map((s) => s.setorId);

  const [cal, leadTasks, projTasks, notes, staleProjects, overdueInv, services, billed, skips] = await Promise.all([
    getCalendarData({ companyId, userId, isManager, userSetorIds }),
    prisma.task.findMany({
      where: { companyId, done: false, dueAt: { lte: todayEnd }, OR: [{ assigneeId: userId }, { assigneeId: null }] },
      select: { id: true, title: true, dueAt: true, lead: { select: { id: true, name: true, phone: true, pipeline: true } } },
      orderBy: { dueAt: "asc" }, take: 20,
    }),
    prisma.projectTask.findMany({
      where: { done: false, ignoredAt: null, aiAssignedAt: null, assigneeId: userId, dueDate: { not: null, lte: todayEnd }, project: { setor: { companyId } } },
      select: { id: true, title: true, dueDate: true, project: { select: { id: true, name: true } } },
      orderBy: { dueDate: "asc" }, take: 20,
    }),
    prisma.assistantNote.findMany({
      where: { userId, done: false, archivedAt: null, delegatedTicketId: null, delegatedAt: null }, // delegado (chamado ou tarefa reatribuída): acompanha na matriz, não cobra
      select: { id: true, kind: true, title: true, dueAt: true, createdAt: true, important: true, urgent: true, source: true, projectTaskIds: true },
      orderBy: [{ urgent: "desc" }, { important: "desc" }, { dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }], take: 80,
    }),
    prisma.setorClickupList.findMany({
      where: {
        setor: { companyId },
        status: { in: ["PLANEJAMENTO", "EM_ANDAMENTO", "AGUARDANDO_CLIENTE"] },
        internalTasks: { none: { done: false, ignoredAt: null } },
        tickets: { none: { status: { in: ["OPEN", "IN_PROGRESS"] } } },
        updatedAt: { lt: staleCut },
        ...(isManager ? {} : { members: { some: { userId } } }),
      },
      select: { id: true, name: true, status: true, updatedAt: true, clientCompany: { select: { name: true } } },
      orderBy: { updatedAt: "asc" }, take: 10,
    }),
    isManager
      ? prisma.clientInvoice.findMany({
          where: { status: "ABERTO", dueDate: { lt: now }, clientCompany: { parentCompanyId: companyId } },
          select: { id: true, description: true, amountCents: true, dueDate: true, clientCompany: { select: { id: true, name: true } } },
          orderBy: { dueDate: "asc" }, take: 10,
        })
      : Promise.resolve([]),
    isManager
      ? prisma.clientService.findMany({
          where: { status: "ATIVO", isRecurring: true, amountCents: { gt: 0 }, clientCompany: { parentCompanyId: companyId } },
          select: { id: true, label: true, amountCents: true, status: true, isRecurring: true, billingCycle: true, renewsAt: true, startedAt: true, endedAt: true, clientCompany: { select: { name: true } } },
        })
      : Promise.resolve([]),
    isManager
      ? prisma.clientInvoice.findMany({ where: { referenceMonth: month, status: { not: "CANCELADO" }, clientCompany: { parentCompanyId: companyId } }, select: { clientServiceId: true, items: { select: { clientServiceId: true } } } })
      : Promise.resolve([]),
    isManager ? prisma.billingSkip.findMany({ where: { month }, select: { clientServiceId: true } }) : Promise.resolve([]),
  ]);

  // Nome do contato: lead → contato da empresa → telefone formatado.
  // WhatsApp do financeiro: quem pediu boleto/nota e está sem resposta vai pro
  // bloco Financeiro (não pro "Esperando por você"). Só pra gestor.
  const pedidosFin = isManager ? await pedidosFinanceiroWhatsapp(companyId, now).catch(() => []) : [];
  const finConvIds = new Set(pedidosFin.map((p) => p.conversationId));
  const contactNames = await resolveContactNames(cal.unansweredConvs.map((c) => ({ companyId: c.companyId, phone: c.phone })));
  const esperandoPorMim: FilaItem[] = [];
  // Grupos ficam de fora: raramente é "alguém esperando VOCÊ", só barulho.
  for (const c of cal.unansweredConvs.filter((c) => !c.isGroup && !finConvIds.has(c.id)).slice(0, 10)) {
    const name = (c as any).leads?.[0]?.name ?? contactNames[`${c.companyId}|${c.phone}`] ?? fmtPhone(c.phone);
    esperandoPorMim.push({ id: c.id, conversationId: c.id, kind: "whatsapp", title: `${name} está esperando resposta`, sub: (c as any).lastMessageBody?.slice(0, 60), when: (c as any).lastMessageAt, link: convHref(c.phone) });
  }
  for (const t of cal.myTickets) {
    esperandoPorMim.push({ id: t.id, kind: "chamado", title: t.title, sub: t.clientCompany?.name ?? (t.type === "INTERNAL" ? "interno" : undefined), when: t.dueDate, overdue: !!t.dueDate && t.dueDate < now, link: appUrl(`/chamados/${t.id}`) });
  }

  // "Hoje" = prazo até hoje, mas atrasado há mais de 7 dias vai pra uma lista
  // separada (atrasadosAntigos) — senão a fila vira um cemitério de prazos
  // vencidos e o que é de hoje some no meio. Ordem: fazer (importante+urgente)
  // → demais, e dentro disso pelo prazo.
  const oldCut = new Date(now); oldCut.setDate(oldCut.getDate() - 7);
  const hoje: FilaItem[] = [];
  const atrasadosAntigos: FilaItem[] = [];
  const pushDue = (it: FilaItem) => ((it.when && it.when < oldCut) ? atrasadosAntigos : hoje).push(it);
  for (const t of leadTasks) pushDue({ id: t.id, kind: "tarefa", title: t.title, sub: `Lead ${t.lead.name ?? fmtPhone(t.lead.phone)}`, when: t.dueAt, overdue: t.dueAt < now, link: leadHref(t.lead), quadrant: "fazer" });
  // Tarefa que já tem item no bloquinho acompanhando (arrastada pra matriz) aparece pelo item.
  const tracked = new Set(notes.flatMap((n) => n.projectTaskIds));
  for (const t of projTasks.filter((t) => !tracked.has(t.id))) pushDue({ id: t.id, projectTaskId: t.id, kind: "tarefa", title: t.title, sub: `Projeto ${t.project.name}`, when: t.dueDate, overdue: !!t.dueDate && t.dueDate < now, link: appUrl(`/projetos/${t.project.id}`), quadrant: "fazer" });
  // Entrada (rotinas) não cobra: só o que o usuário anotou entra na fila.
  const isRoutineNote = (n: { source: string }) => n.source === "MCP" || n.source === "WEBHOOK";
  const entradaCount = notes.filter(isRoutineNote).length;
  for (const n of notes) {
    if (isRoutineNote(n)) continue;
    if (!n.dueAt || n.dueAt > todayEnd) continue;
    pushDue({ id: n.id, kind: n.kind === "REMINDER" ? "lembrete" : "pessoal", title: n.title, when: n.dueAt, overdue: n.dueAt < now, link: appUrl("/assistente?aba=bloquinho"), quadrant: quadrantOf(n.important, n.urgent), noteId: n.id, fromRoutine: n.source === "MCP" || n.source === "WEBHOOK" });
  }
  const QORDER: Record<string, number> = { fazer: 0, delegar: 1, agendar: 2, eliminar: 3 };
  const byQuadThenWhen = (a: FilaItem, b: FilaItem) => (QORDER[a.quadrant ?? "fazer"] - QORDER[b.quadrant ?? "fazer"]) || ((a.when?.getTime() ?? 0) - (b.when?.getTime() ?? 0));
  hoje.sort(byQuadThenWhen);
  atrasadosAntigos.sort(byQuadThenWhen);

  // Negociações: Oportunidade (mais perto de fechar) antes de Lead; dentro de
  // cada uma, retorno vencido antes de "esfriando".
  const tagOf = (p: string | null): "Oportunidade" | "Lead" => (p === "OPORTUNIDADES" ? "Oportunidade" : "Lead");
  const followUps: FilaItem[] = [
    ...cal.leadsFollowUp.slice(0, 10).map((l): FilaItem => ({ id: l.id, leadId: l.id, kind: "followup", tag: tagOf(l.pipeline), title: `Retornar para ${l.name ?? fmtPhone(l.phone)}`, when: (l as any).expectedReturnAt, overdue: true, link: leadHref(l) })),
    ...cal.staleLeads.slice(0, 5).map((l): FilaItem => ({ id: l.id, leadId: l.id, kind: "followup", tag: tagOf(l.pipeline), title: `${l.name ?? fmtPhone(l.phone)} esfriando (sem contato há dias)`, link: leadHref(l) })),
  ].sort((a, b) => (a.tag === b.tag ? 0 : a.tag === "Oportunidade" ? -1 : 1));

  const semProximaAcao: FilaItem[] = staleProjects.map((p) => ({
    id: p.id, kind: "projeto_parado", title: p.name, sub: `${p.clientCompany?.name ?? "sem cliente"} · sem tarefa aberta desde ${fmtDate(p.updatedAt)}`, when: p.updatedAt, link: appUrl(`/projetos/${p.id}`),
  }));

  const financeiro: FilaItem[] = [];
  const PEDIDOS_MAX = 5;
  for (const p of pedidosFin.slice(0, PEDIDOS_MAX)) {
    financeiro.push({ id: `fin-${p.conversationId}`, conversationId: p.conversationId, kind: "whatsapp", title: `${p.name} aguardando ${p.what}`, sub: p.snippet, when: p.at, overdue: !!p.at && now.getTime() - p.at.getTime() > 24 * 3600_000, link: convHref(p.phone) });
  }
  if (pedidosFin.length > PEDIDOS_MAX) financeiro.push({ id: "fin-mais", kind: "financeiro", title: `…e mais ${pedidosFin.length - PEDIDOS_MAX} aguardando boleto/nota no WhatsApp do financeiro`, link: appUrl("/whatsapp") });
  const brlFmt = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  if (overdueInv.length > 3) {
    // Muitas atrasadas = uma linha só, senão a fila vira o relatório financeiro.
    const total = overdueInv.reduce((a, i) => a + i.amountCents, 0);
    financeiro.push({ id: "atrasadas", kind: "financeiro", title: `${overdueInv.length} cobranças atrasadas · ${brlFmt(total)}`, sub: overdueInv.slice(0, 3).map((i) => i.clientCompany.name).join(", ") + "…", overdue: true, link: appUrl("/financeiro"), quadrant: "delegar" });
  } else {
    for (const i of overdueInv) financeiro.push({ id: i.id, kind: "financeiro", title: `${i.clientCompany.name}: ${brlFmt(i.amountCents)} atrasado`, sub: i.description, when: i.dueDate, overdue: true, link: appUrl(`/empresas/${i.clientCompany.id}?aba=financeiro`), quadrant: "delegar" });
  }
  if (services.length) {
    const { dueInMonth } = await import("@/app/(admin)/financeiro/lib");
    const billedSet = billedServiceIds(billed);
    const skipSet = new Set(skips.map((s) => s.clientServiceId));
    const pend = services.filter((s) => dueInMonth(s as any, month) && !billedSet.has(s.id) && !skipSet.has(s.id));
    if (pend.length) financeiro.push({ id: `faturar-${month}`, kind: "financeiro", title: `${pend.length} contrato(s) a faturar em ${month}`, sub: pend.slice(0, 4).map((s) => s.clientCompany.name).join(", ") + (pend.length > 4 ? "…" : ""), link: appUrl("/financeiro/lancamentos") });
  }

  const bloquinho: FilaItem[] = notes
    .filter((n) => !isRoutineNote(n) && (!n.dueAt || n.dueAt > todayEnd))
    .slice(0, 12)
    .map((n) => ({ id: n.id, kind: n.kind === "REMINDER" ? "lembrete" : "pessoal", title: `${n.kind === "IDEA" ? "💡 " : n.kind === "NOTE" ? "📝 " : n.kind === "REMINDER" ? "⏰ " : "☑️ "}${n.title}`, when: n.dueAt, link: appUrl("/assistente?aba=bloquinho"), quadrant: quadrantOf(n.important, n.urgent), noteId: n.id }));

  return { esperandoPorMim, hoje, atrasadosAntigos, followUps, semProximaAcao, financeiro, bloquinho, entradaCount, generatedAt: now.toISOString() };
}

export function quadrantOf(important: boolean, urgent: boolean): "fazer" | "agendar" | "delegar" | "eliminar" {
  return important ? (urgent ? "fazer" : "agendar") : (urgent ? "delegar" : "eliminar");
}

/** Texto compacto da fila (WhatsApp / contexto da IA). */
export function formatFila(f: FilaDoDia, opts?: { max?: number }): string {
  const max = opts?.max ?? 6;
  const sec = (title: string, items: FilaItem[]) => {
    if (!items.length) return null;
    const lines = items.slice(0, max).map((i) => `• ${i.overdue ? "⚠️ " : ""}${i.tag ? `[${i.tag}] ` : ""}${i.title}${i.sub ? ` — ${i.sub}` : ""}${i.when ? ` (${fmtDateTime(i.when)})` : ""}`);
    if (items.length > max) lines.push(`  …e mais ${items.length - max}`);
    return `*${title}* (${items.length})\n${lines.join("\n")}`;
  };
  const blocks = [
    f.atrasadosAntigos.length ? `*⚠️ ${f.atrasadosAntigos.length} atrasado(s) há mais de 7 dias* — vale uma triagem: feito, adiar, delegar ou arquivar.` : null,
    sec("⏳ Esperando por você", f.esperandoPorMim),
    sec("📅 Hoje", f.hoje),
    sec("🤝 Negociações", f.followUps),
    sec("🕳️ Sem próxima ação", f.semProximaAcao),
    sec("💰 Financeiro", f.financeiro),
  ].filter(Boolean);
  return blocks.length ? blocks.join("\n\n") : "Nada pendente. Dia limpo. ✅";
}

/**
 * Resumo das 8h no WhatsApp: a MESMA fila da tela (limite de 7, ver fila-cap.ts),
 * separada por assunto, com a agenda do dia em cima (pra ver se tem reunião)
 * e a contagem da Entrada embaixo. Financeiro é 1 linha por assunto.
 */
export function formatResumo(f: FilaDoDia, opts: { agenda?: { time: string | null; title: string; meet: boolean }[] | null } = {}): string {
  const { visible, laterCount } = capFila({ esperandoPorMim: f.esperandoPorMim, hoje: f.hoje, followUps: f.followUps });
  // Conversa (WhatsApp) leva o link: no celular, um toque abre direto pra responder.
  const line = (i: FilaItem) => `• ${i.overdue ? "⚠️ " : ""}${i.tag ? `[${i.tag}] ` : ""}${i.title}${i.sub ? ` — ${i.sub}` : ""}${i.kind === "whatsapp" && i.link ? `\n  ${i.link}` : ""}`;
  const sec = (title: string, items: FilaItem[]) => (items.length ? `*${title}*\n${items.map(line).join("\n")}` : null);
  const pessoas = visible.esperandoPorMim.filter((i) => i.kind === "whatsapp");
  const chamados = visible.esperandoPorMim.filter((i) => i.kind !== "whatsapp");
  const agenda = opts.agenda == null ? null
    : opts.agenda.length ? `*📅 Agenda de hoje*\n${opts.agenda.map((e) => `• ${e.time ?? "dia todo"} — ${e.title}${e.meet ? " (Meet)" : ""}`).join("\n")}`
    : "*📅 Agenda de hoje*\nSem reunião marcada.";
  const blocks = [
    agenda,
    sec("💬 Esperando resposta", pessoas),
    sec("🎫 Chamados", chamados),
    sec("✅ Pra fazer hoje", visible.hoje),
    sec("🤝 Negociações", visible.followUps),
    sec("💰 Financeiro", f.financeiro.map((i) => (i.kind === "whatsapp" ? i : { ...i, sub: undefined }))),
    laterCount ? `_…e mais ${laterCount} pra depois, na tela._` : null,
    f.atrasadosAntigos.length ? `⚠️ ${f.atrasadosAntigos.length} atrasado(s) há mais de 7 dias esperando triagem.` : null,
    f.entradaCount ? `📥 ${f.entradaCount} na Entrada pra triar (rotinas — não cobram).` : null,
  ].filter(Boolean);
  return blocks.length ? blocks.join("\n\n") : "Nada pendente. Dia limpo. ✅";
}

export const filaDoDia: ToolDef<Record<string, never>> = {
  name: "fila_do_dia",
  description:
    "A fila de próximas ações do usuário AGORA: conversas de WhatsApp esperando resposta, chamados dele, tarefas e lembretes com prazo até hoje, follow-ups vencidos, projetos ativos sem nenhuma tarefa aberta, cobranças atrasadas e contratos a faturar. Use pra 'o que tenho pra hoje', 'resumo', 'o que estou esquecendo'.",
  input_schema: { type: "object", properties: {} },
  run: async (_i, ctx) => {
    const f = await buildFilaDoDia({ userId: ctx.userId, companyId: ctx.companyId, isManager: ctx.isAdmin });
    return ok(formatFila(f, { max: 8 }), { data: f });
  },
};
