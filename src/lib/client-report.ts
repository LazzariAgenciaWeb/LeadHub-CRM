// Relatório mensal "o que fizemos por você" de um cliente da agência.
//
// Uma fonte só para as duas portas: o portal logado (/meu-espaco/relatorios) e
// o link público sem login (/relatorio/[token]). Junta, do mês escolhido:
//   - tarefas dos projetos visíveis ao cliente, agrupadas por ETAPA do projeto
//     (com o descritivo, o checklist e as atualizações que o cliente pode ver);
//   - chamados do cliente abertos ou resolvidos no mês;
//   - o que está esperando o cliente AGORA (peça pra aprovar, retorno, chamado
//     pra confirmar), com há quantos dias espera.
// Tarefa interna, etapa oculta e comentário interno nunca entram.

import { prisma } from "@/lib/prisma";
import { readChecklist, sanitizeComments } from "@/lib/checklist";

export const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

export type ReportStatus = "feito" | "fazendo" | "esperando";

export type ReportTask = {
  id: string;
  titulo: string;
  descricao: string | null;
  feito: string[];      // checklist marcado
  pendente: string[];   // checklist ainda aberto
  atualizacoes: { texto: string; em: string; doCliente: boolean }[];
  status: ReportStatus;
  concluidaEm: string | null;
  inicio: string | null;
  prazo: string | null;
  etapa: string | null;
  projeto: string;
  aprovarUrl: string | null;
};

export type ReportEtapa = {
  id: string;
  nome: string;
  numero: number;
  situacao: "concluida" | "atual" | "proxima";
  tarefas: ReportTask[];
};

export type ReportProjeto = { id: string; nome: string; etapas: ReportEtapa[] };

export type ReportEsperando = {
  tipo: "aprovacao" | "retorno" | "confirmacao";
  titulo: string;
  contexto: string;
  desde: string;
  url: string | null;
};

export type ReportChamado = {
  id: string;
  titulo: string;
  status: string;
  abertoEm: string;
  resolvidoEm: string | null;
  projeto: string | null;
  etapa: string | null;
  url: string | null;
};

export type ClientReport = {
  cliente: string;
  agencia: { name: string; logoUrl: string | null; color: string | null };
  mes: string;            // "2026-11"
  mesRotulo: string;      // "novembro de 2026"
  mesNome: string;        // "novembro"
  mesCorrente: boolean;
  opcoesMes: { valor: string; rotulo: string }[];
  projetos: ReportProjeto[];
  chamados: ReportChamado[];
  esperando: ReportEsperando[];
  resumo: { feitas: number; fazendo: number; chamadosResolvidos: number; chamadosAbertos: number };
};

// Mês fechado no fuso de Brasília (o servidor roda em UTC).
const TZ_OFFSET = "-03:00";
function janela(mes: string) {
  const [a, m] = mes.split("-").map(Number);
  const prox = m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
  return { de: new Date(`${mes}-01T00:00:00${TZ_OFFSET}`), ate: new Date(`${prox}-01T00:00:00${TZ_OFFSET}`), ano: a, idx: m - 1 };
}

function mesAtualBR(): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return `${p.find((x) => x.type === "year")!.value}-${p.find((x) => x.type === "month")!.value}`;
}

function opcoesMes(): { valor: string; rotulo: string }[] {
  const [a, m] = mesAtualBR().split("-").map(Number);
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(a, m - 1 - i, 1));
    const valor = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    return { valor, rotulo: `${MESES[d.getUTCMonth()]} de ${d.getUTCFullYear()}` };
  });
}

/** Valida o ?mes= da URL; fora do formato, cai no mês corrente. */
export function normalizarMes(raw: string | undefined | null): string {
  return raw && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : mesAtualBR();
}

// Marcadores de imagem inline do descritivo ([[img:id]]) não fazem sentido no relatório.
const limpar = (s: string | null | undefined) => (s ?? "").replace(/\[\[img:[^\]]+\]\]/g, "").replace(/\n{3,}/g, "\n\n").trim();
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function buildClientReport(clientCompanyId: string, mesRaw?: string | null): Promise<ClientReport | null> {
  const mes = normalizarMes(mesRaw);
  const { de, ate, ano, idx } = janela(mes);
  const mesCorrente = mes === mesAtualBR();
  const agora = new Date();
  const dentro = (d: Date | null | undefined) => !!d && d >= de && d < ate;

  const company = await prisma.company.findUnique({
    where: { id: clientCompanyId },
    select: {
      name: true, tradeName: true,
      parentCompany: { select: { name: true, tradeName: true, logoUrl: true, brandColor: true } },
    },
  });
  if (!company) return null;

  const projetosRaw = await prisma.setorClickupList.findMany({
    where:   { clientCompanyId, status: { not: "CANCELADO" } },
    orderBy: [{ createdAt: "desc" }],
    select: {
      id: true, name: true,
      serviceSteps: {
        where:   { visibleToClient: true },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }],
        select:  { id: true, name: true, completedAt: true, service: { select: { name: true } } },
      },
      internalTasks: {
        where:  { visibleToClient: true, ignoredAt: null },
        select: {
          id: true, title: true, description: true, stage: true, projectServiceId: true,
          checklist: true, comments: true, status: true, done: true,
          startDate: true, dueDate: true, completedAt: true, updatedAt: true,
          approvalToken: true, approvalSentAt: true,
        },
      },
    },
  });

  // Desde quando cada tarefa está esperando o cliente: a última passagem pra
  // AGUARDANDO_CLIENTE no histórico (sem ela, o envio da aprovação ou a última edição).
  const esperandoIds = projetosRaw.flatMap((p) => p.internalTasks.filter((t) => !t.done && t.status === "AGUARDANDO_CLIENTE").map((t) => t.id));
  const eventosEspera = esperandoIds.length
    ? await prisma.projectTaskEvent.findMany({
        where:   { taskId: { in: esperandoIds }, type: "STATUS", toText: "AGUARDANDO_CLIENTE" },
        orderBy: { createdAt: "asc" },
        select:  { taskId: true, createdAt: true },
      })
    : [];
  const esperaDesde = new Map<string, Date>();
  for (const e of eventosEspera) esperaDesde.set(e.taskId, e.createdAt);

  const esperando: ReportEsperando[] = [];
  const projetos: ReportProjeto[] = [];
  let feitas = 0, fazendo = 0;

  for (const p of projetosRaw) {
    const etapaNome = new Map(p.serviceSteps.map((s) => [s.id, s.name || s.service?.name || "Etapa"]));

    const tarefas: (ReportTask & { etapaId: string | null })[] = [];
    for (const t of p.internalTasks) {
      const esperandoCliente = !t.done && t.status === "AGUARDANDO_CLIENTE";
      const etapaId = t.projectServiceId && etapaNome.has(t.projectServiceId) ? t.projectServiceId : null;
      const etapa = etapaId ? etapaNome.get(etapaId)! : (t.stage?.trim() || null);
      // Etapa oculta do cliente: a tarefa dela também some.
      if (t.projectServiceId && !etapaNome.has(t.projectServiceId)) continue;

      const aprovarUrl = esperandoCliente && t.approvalToken && t.approvalSentAt ? `/aprovar/${t.approvalToken}` : null;
      if (esperandoCliente) {
        esperando.push({
          tipo:     aprovarUrl ? "aprovacao" : "retorno",
          titulo:   t.title,
          contexto: [p.name, etapa].filter(Boolean).join(" · "),
          desde:    (esperaDesde.get(t.id) ?? t.approvalSentAt ?? t.updatedAt).toISOString(),
          url:      aprovarUrl,
        });
      }

      // Entra no mês: concluída dentro dele, ou (no mês corrente) aberta e em andamento.
      const concluidaNoMes = t.done && dentro(t.completedAt);
      const emAndamento = mesCorrente && !t.done && (
        t.status === "EM_PRODUCAO" || esperandoCliente || (!!t.startDate && t.startDate <= agora)
      );
      if (!concluidaNoMes && !emAndamento) continue;

      const check = readChecklist(t.checklist);
      const coments = (sanitizeComments(t.comments) ?? [])
        .filter((c) => c.vis !== false)
        .map((c) => ({ texto: limpar(c.text), em: c.at, doCliente: c.by === "client" }))
        .filter((c) => c.texto)
        .slice(-12);

      const status: ReportStatus = t.done ? "feito" : esperandoCliente ? "esperando" : "fazendo";
      if (status === "feito") feitas++; else fazendo++;
      tarefas.push({
        id: t.id, etapaId,
        titulo: t.title,
        descricao: limpar(t.description) || null,
        feito: check.filter((c) => c.done).map((c) => c.text),
        pendente: check.filter((c) => !c.done).map((c) => c.text),
        atualizacoes: coments,
        status,
        concluidaEm: iso(t.completedAt),
        inicio: iso(t.startDate),
        prazo: iso(t.dueDate),
        etapa,
        projeto: p.name,
        aprovarUrl,
      });
    }

    // Etapas na ordem do projeto. Concluída = encerrada ou com tudo feito; a
    // primeira que não está concluída é a atual.
    const etapas: ReportEtapa[] = [];
    let atualMarcada = false;
    p.serviceSteps.forEach((s, i) => {
      const daEtapa = p.internalTasks.filter((t) => t.projectServiceId === s.id);
      const concluida = !!s.completedAt || (daEtapa.length > 0 && daEtapa.every((t) => t.done));
      let situacao: ReportEtapa["situacao"] = concluida ? "concluida" : "proxima";
      if (!concluida && !atualMarcada) { situacao = "atual"; atualMarcada = true; }
      etapas.push({
        id: s.id, nome: etapaNome.get(s.id)!, numero: i + 1, situacao,
        tarefas: tarefas.filter((t) => t.etapaId === s.id),
      });
    });

    // Tarefas sem etapa cadastrada: agrupa pelo rótulo livre (stage) ou "Outras entregas".
    const soltas = tarefas.filter((t) => !t.etapaId);
    const porRotulo = new Map<string, ReportTask[]>();
    for (const t of soltas) {
      const k = t.etapa || "Outras entregas";
      porRotulo.set(k, [...(porRotulo.get(k) ?? []), t]);
    }
    for (const [nome, ts] of porRotulo) {
      etapas.push({ id: `${p.id}:${nome}`, nome, numero: 0, situacao: ts.every((t) => t.status === "feito") ? "concluida" : "atual", tarefas: ts });
    }

    if (etapas.length || tarefas.length) {
      // Ordem dentro da etapa: em andamento/esperando primeiro, depois as feitas da mais recente.
      for (const e of etapas) {
        e.tarefas.sort((a, b) =>
          (a.status === "feito" ? 1 : 0) - (b.status === "feito" ? 1 : 0) ||
          (b.concluidaEm ?? "").localeCompare(a.concluidaEm ?? ""));
      }
      projetos.push({ id: p.id, nome: p.name, etapas });
    }
  }

  const chamados = await chamadosDoMes(clientCompanyId, de, ate);
  for (const c of chamados) {
    if (c.status === "RESOLVED" && c.url && c.resolvidoEm) {
      esperando.push({ tipo: "confirmacao", titulo: c.titulo, contexto: "Chamado resolvido", desde: c.resolvidoEm, url: c.url });
    }
  }
  // Chamado resolvido de mês anterior que ainda espera confirmação também conta.
  const pendConfirm = await prisma.ticket.findMany({
    where: {
      clientCompanyId, isInternal: false, type: "SUPPORT", status: "RESOLVED", publicToken: { not: null },
      id: { notIn: chamados.map((c) => c.id) },
    },
    select: { title: true, updatedAt: true, publicToken: true },
  });
  for (const t of pendConfirm) {
    esperando.push({ tipo: "confirmacao", titulo: t.title, contexto: "Chamado resolvido", desde: t.updatedAt.toISOString(), url: `/acompanhar/${t.publicToken}` });
  }
  esperando.sort((a, b) => a.desde.localeCompare(b.desde));

  const ag = company.parentCompany;
  return {
    cliente: company.tradeName || company.name,
    agencia: { name: ag?.tradeName || ag?.name || "Sua agência", logoUrl: ag?.logoUrl ?? null, color: ag?.brandColor ?? null },
    mes, mesRotulo: `${MESES[idx]} de ${ano}`, mesNome: MESES[idx], mesCorrente,
    opcoesMes: opcoesMes(),
    projetos,
    chamados,
    esperando,
    resumo: {
      feitas, fazendo,
      chamadosResolvidos: chamados.filter((c) => c.resolvidoEm && dentro(new Date(c.resolvidoEm))).length,
      chamadosAbertos:    chamados.filter((c) => dentro(new Date(c.abertoEm))).length,
    },
  };
}

/**
 * Chamados do cliente com movimento no mês: abertos ou resolvidos dentro dele.
 * Ticket não guarda "resolvido em": vem da última mudança de status pra
 * RESOLVED/CLOSED no histórico (Activity); sem histórico (status mudado pelo
 * ClickUp/automação), cai em autoClosedAt/confirmedAt e por último updatedAt.
 */
async function chamadosDoMes(clientCompanyId: string, de: Date, ate: Date): Promise<ReportChamado[]> {
  const tickets = await prisma.ticket.findMany({
    where: {
      clientCompanyId, isInternal: false, type: "SUPPORT",
      OR: [
        { createdAt: { gte: de, lt: ate } },
        { status: { in: ["RESOLVED", "CLOSED"] }, updatedAt: { gte: de } },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, title: true, status: true, createdAt: true, updatedAt: true,
      autoClosedAt: true, confirmedAt: true, publicToken: true,
      projeto: { select: { name: true } },
      etapa:   { select: { name: true, service: { select: { name: true } } } },
    },
  });
  if (tickets.length === 0) return [];

  const mudancas = await prisma.activity.findMany({
    where:   { ticketId: { in: tickets.map((t) => t.id) }, type: "STATUS_CHANGED" },
    orderBy: { createdAt: "asc" },
    select:  { ticketId: true, meta: true, createdAt: true },
  });
  const fechouEm = new Map<string, Date>();
  for (const m of mudancas) {
    const to = (m.meta as { to?: string } | null)?.to;
    if (m.ticketId && (to === "RESOLVED" || to === "CLOSED")) fechouEm.set(m.ticketId, m.createdAt);
  }

  const dentro = (d: Date) => d >= de && d < ate;
  const out: ReportChamado[] = [];
  for (const t of tickets) {
    const resolvido = t.status === "RESOLVED" || t.status === "CLOSED";
    const resolvidoEm = resolvido ? fechouEm.get(t.id) ?? t.autoClosedAt ?? t.confirmedAt ?? t.updatedAt : null;
    if (!dentro(t.createdAt) && !(resolvidoEm && dentro(resolvidoEm))) continue;
    out.push({
      id: t.id, titulo: t.title, status: t.status,
      abertoEm: t.createdAt.toISOString(),
      resolvidoEm: iso(resolvidoEm),
      projeto: t.projeto?.name ?? null,
      etapa: t.etapa ? (t.etapa.name || t.etapa.service?.name || null) : null,
      url: t.publicToken ? `/acompanhar/${t.publicToken}` : null,
    });
  }
  return out;
}
