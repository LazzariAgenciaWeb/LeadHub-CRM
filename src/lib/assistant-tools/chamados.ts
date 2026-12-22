import { prisma } from "@/lib/prisma";
import type { Prisma, TicketStatus } from "@/generated/prisma";
import { getUserPermissions } from "@/lib/user-permissions";
import { getViewer, ticketVisibilityWhere } from "@/lib/visibility";
import { setTicketsStatus, TICKET_STATUS_LABEL } from "@/lib/ticket-status";
import { type ToolDef, type ToolContext, ok, fail, appUrl, fmtDateTime } from "./types";

/**
 * CHAMADOS: listar (só leitura) e encerrar em lote.
 *
 * Escopo igual ao da tela: empresa do contexto, permissão de chamados do setor
 * e visibilidade aberto/restrito (lib/visibility). A regra de encerramento
 * mora em lib/ticket-status — a mesma que o PATCH da tela usa.
 */

const DAY = 86_400_000;

const STATUS_FILTER: Record<string, TicketStatus[] | null> = {
  ativos: ["OPEN", "IN_PROGRESS"],
  aberto: ["OPEN"],
  em_atendimento: ["IN_PROGRESS"],
  resolvido: ["RESOLVED"],
  encerrado: ["CLOSED"],
  todos: null,
};

// Não existe campo de origem no chamado: ela se deduz do que ficou gravado.
const ORIGENS = ["whatsapp_grupo", "whatsapp", "email", "portal", "ia"] as const;
type Origem = (typeof ORIGENS)[number];

function origemWhere(o: Origem): Prisma.TicketWhereInput {
  switch (o) {
    case "whatsapp_grupo": return { phone: { contains: "@g.us" } };
    case "whatsapp": return { AND: [{ phone: { not: null } }, { NOT: { phone: { contains: "@g.us" } } }] };
    case "email": return { inboxEmails: { some: {} } };
    case "portal": return { messages: { some: { source: "CLIENT_PORTAL" } } };
    case "ia": return { category: "ia-triagem" };
  }
}

function origensDe(t: { phone: string | null; category: string | null; _count: { inboxEmails: number }; portal: number }): string[] {
  const o: string[] = [];
  if (t.phone) o.push(t.phone.includes("@g.us") ? "WhatsApp (grupo)" : "WhatsApp");
  if (t._count.inboxEmails > 0) o.push("e-mail");
  if (t.portal > 0) o.push("portal do cliente");
  if (t.category === "ia-triagem") o.push("agente de IA");
  return o;
}

async function acesso(ctx: ToolContext) {
  const session = { user: { id: ctx.userId, role: ctx.role, companyId: ctx.companyId } };
  const perms = await getUserPermissions(session);
  if (!perms || (!perms.isAdmin && !perms.canViewTickets)) return null;
  return { viewer: await getViewer(session) };
}

export const listarChamados: ToolDef<{
  status?: string; setor?: string; responsavel?: string; cliente?: string; origem?: Origem;
  tipo?: "cliente" | "interno"; abertoHaMaisDeDias?: number; texto?: string;
  ordem?: "mais_antigos" | "mais_recentes"; pagina?: number; porPagina?: number;
}> = {
  name: "listar_chamados",
  description:
    "Lista os CHAMADOS da empresa, paginado e com o total do filtro. Filtros combináveis: status (ativos = aberto + em atendimento [padrão], aberto, em_atendimento, resolvido = a equipe resolveu e o cliente tem até 3 dias úteis pra confirmar, encerrado = fechado, todos); setor (id ou trecho do nome — use listar_setores); responsavel (id, trecho do nome, 'eu' ou 'nenhum' — use listar_usuarios); cliente (clientCompanyId ou trecho do nome); tipo (cliente = demanda de cliente, interno = tarefa da equipe); abertoHaMaisDeDias; texto (no título e na descrição); origem. ORIGEM não é um campo gravado — é deduzida: whatsapp_grupo/whatsapp = chamado ligado a um grupo/conversa (phone), email = tem e-mail da caixa vinculado, portal = o cliente abriu ou escreveu pelo portal, ia = aberto pelo agente de IA; chamado aberto por rotina ou pelo assistente não tem marca própria e não dá pra filtrar. Devolve id, título, cliente, setor, status, etapa, responsável, data de abertura, ÚLTIMA MOVIMENTAÇÃO (a mais recente entre mensagem e evento do histórico — status, etapa, responsável…) e RESPOSTA NOSSA: true quando há mensagem pública da equipe no chamado depois da abertura (não contam nota interna, a mensagem de abertura e comentário vindo do ClickUp, que entra como do cliente). Resposta dada direto no grupo/conversa do WhatsApp ou por e-mail fora do chamado NÃO aparece aqui — confira com historico_grupo, historico_conversa ou listar_emails antes de afirmar que ninguém respondeu. Ordem padrão: mais antigos primeiro. porPagina padrão 30, máx. 100; use pagina pra seguir.",
  input_schema: {
    type: "object",
    properties: {
      status: { type: "string", enum: Object.keys(STATUS_FILTER) },
      setor: { type: "string" },
      responsavel: { type: "string" },
      cliente: { type: "string" },
      origem: { type: "string", enum: [...ORIGENS] },
      tipo: { type: "string", enum: ["cliente", "interno"] },
      abertoHaMaisDeDias: { type: "integer", minimum: 0 },
      texto: { type: "string" },
      ordem: { type: "string", enum: ["mais_antigos", "mais_recentes"] },
      pagina: { type: "integer", minimum: 1 },
      porPagina: { type: "integer", minimum: 1, maximum: 100 },
    },
  },
  run: async (input, ctx) => {
    const a = await acesso(ctx);
    if (!a) return fail("Sem permissão pra ver chamados (o setor do usuário não tem 'ver chamados').");

    const and: Prisma.TicketWhereInput[] = [{ companyId: ctx.companyId }];
    // Chamado interno da plataforma (isInternal) só o SUPER_ADMIN vê — igual à tela.
    if (ctx.role !== "SUPER_ADMIN") and.push({ isInternal: false });
    const vis = ticketVisibilityWhere(a.viewer);
    if (vis) and.push(vis as Prisma.TicketWhereInput);

    const statusKey = input.status ?? "ativos";
    if (!(statusKey in STATUS_FILTER)) return fail(`status inválido. Use: ${Object.keys(STATUS_FILTER).join(", ")}.`);
    const st = STATUS_FILTER[statusKey];
    if (st) and.push({ status: { in: st } });

    if (input.setor?.trim()) {
      const q = input.setor.trim();
      const setores = await prisma.setor.findMany({
        where: { companyId: ctx.companyId, OR: [{ id: q }, { name: { contains: q, mode: "insensitive" } }] },
        select: { id: true },
      });
      if (!setores.length) return fail(`Nenhum setor "${q}" nesta empresa. Veja os nomes com listar_setores.`);
      and.push({ setorId: { in: setores.map((s) => s.id) } });
    }

    if (input.responsavel?.trim()) {
      const q = input.responsavel.trim();
      const low = q.toLowerCase();
      if (low === "eu") and.push({ assigneeId: ctx.userId });
      else if (low === "nenhum" || low === "ninguem" || low === "ninguém") and.push({ assigneeId: null });
      else {
        const users = await prisma.user.findMany({
          where: {
            companyId: ctx.companyId, role: { not: "SUPER_ADMIN" },
            OR: [{ id: q }, { name: { contains: q, mode: "insensitive" } }],
          },
          select: { id: true },
        });
        if (!users.length) return fail(`Nenhum usuário "${q}" na equipe. Veja os nomes com listar_usuarios.`);
        and.push({ assigneeId: { in: users.map((u) => u.id) } });
      }
    }

    if (input.cliente?.trim()) {
      const q = input.cliente.trim();
      and.push({
        OR: [
          { clientCompanyId: q },
          { clientCompany: { name: { contains: q, mode: "insensitive" } } },
          { clientCompany: { tradeName: { contains: q, mode: "insensitive" } } },
        ],
      });
    }

    if (input.origem) {
      if (!ORIGENS.includes(input.origem)) return fail(`origem inválida. Use: ${ORIGENS.join(", ")}.`);
      and.push(origemWhere(input.origem));
    }
    if (input.tipo) and.push({ type: input.tipo === "interno" ? "INTERNAL" : "SUPPORT" });
    if (input.abertoHaMaisDeDias != null && input.abertoHaMaisDeDias >= 0) {
      and.push({ createdAt: { lt: new Date(ctx.now.getTime() - input.abertoHaMaisDeDias * DAY) } });
    }
    if (input.texto?.trim()) {
      const q = input.texto.trim();
      and.push({ OR: [{ title: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }] });
    }

    const where: Prisma.TicketWhereInput = { AND: and };
    const porPagina = Math.min(100, Math.max(1, Math.floor(input.porPagina ?? 30)));
    const pagina = Math.max(1, Math.floor(input.pagina ?? 1));
    const dir = input.ordem === "mais_recentes" ? "desc" : "asc";

    const [total, rows] = await Promise.all([
      prisma.ticket.count({ where }),
      prisma.ticket.findMany({
        where,
        orderBy: [{ createdAt: dir }, { id: "asc" }],
        skip: (pagina - 1) * porPagina,
        take: porPagina,
        select: {
          id: true, title: true, status: true, ticketStage: true, type: true, createdAt: true,
          dueDate: true, phone: true, category: true,
          clientCompany: { select: { id: true, name: true, tradeName: true } },
          setor: { select: { id: true, name: true } },
          assignee: { select: { id: true, name: true } },
          _count: { select: { inboxEmails: true } },
          messages: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true, authorRole: true, authorName: true, isInternal: true } },
          activities: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true, body: true } },
        },
      }),
    ]);

    const ids = rows.map((r) => r.id);
    const [nossas, portal] = ids.length
      ? await Promise.all([
          // Última mensagem pública da equipe, por chamado.
          prisma.ticketMessage.groupBy({
            by: ["ticketId"],
            where: { ticketId: { in: ids }, isInternal: false, source: "LEADHUB", authorRole: { not: "CLIENT" } },
            _max: { createdAt: true },
          }),
          prisma.ticketMessage.groupBy({
            by: ["ticketId"],
            where: { ticketId: { in: ids }, source: "CLIENT_PORTAL" },
            _count: { _all: true },
          }),
        ])
      : [[], []];
    const nossaPor = new Map(nossas.map((n) => [n.ticketId, n._max.createdAt]));
    const portalPor = new Map(portal.map((p) => [p.ticketId, p._count._all]));

    const itens = rows.map((r) => {
      const msg = r.messages[0];
      const act = r.activities[0];
      const ultima =
        msg && (!act || msg.createdAt >= act.createdAt)
          ? { em: msg.createdAt, oQue: msg.isInternal ? `nota interna de ${msg.authorName}` : `mensagem de ${msg.authorRole === "CLIENT" ? "cliente" : "equipe"} (${msg.authorName})` }
          : act ? { em: act.createdAt, oQue: (act.body ?? "evento no histórico").slice(0, 140) } : { em: r.createdAt, oQue: "abertura" };
      // A mensagem de abertura nasce junto com o chamado: não é resposta.
      const nossa = nossaPor.get(r.id) ?? null;
      const respondida = !!nossa && nossa.getTime() - r.createdAt.getTime() > 5_000;
      return {
        id: r.id,
        titulo: r.title,
        cliente: r.clientCompany ? (r.clientCompany.tradeName || r.clientCompany.name) : null,
        clientCompanyId: r.clientCompany?.id ?? null,
        tipo: r.type === "INTERNAL" ? "interno" : "cliente",
        setor: r.setor?.name ?? null,
        status: TICKET_STATUS_LABEL[r.status] ?? r.status,
        statusCodigo: r.status,
        etapa: r.ticketStage,
        responsavel: r.assignee?.name ?? null,
        abertoEm: r.createdAt.toISOString(),
        diasAberto: Math.floor((ctx.now.getTime() - r.createdAt.getTime()) / DAY),
        prazo: r.dueDate?.toISOString() ?? null,
        ultimaMovimentacao: { em: ultima.em.toISOString(), oQue: ultima.oQue },
        respostaNossa: respondida,
        ultimaRespostaNossaEm: respondida ? nossa!.toISOString() : null,
        origem: origensDe({ phone: r.phone, category: r.category, _count: r._count, portal: portalPor.get(r.id) ?? 0 }),
        link: appUrl(`/chamados/${r.id}`),
      };
    });

    const paginas = Math.max(1, Math.ceil(total / porPagina));
    const linha = (i: (typeof itens)[number]) =>
      `- ${i.titulo} · ${i.cliente ?? (i.tipo === "interno" ? "interno" : "sem cliente")} · ${i.status}${i.etapa ? ` (${i.etapa})` : ""} · ${i.setor ?? "sem setor"} · ${i.responsavel ?? "sem responsável"} · aberto ${fmtDateTime(new Date(i.abertoEm))} (${i.diasAberto}d) · últ. mov. ${fmtDateTime(new Date(i.ultimaMovimentacao.em))} · ${i.respostaNossa ? "respondido" : "SEM resposta nossa no chamado"}${i.origem.length ? ` · ${i.origem.join("+")}` : ""} · id=${i.id}`;
    const head = `${total} chamado(s) · página ${pagina}/${paginas}`;
    const tail = pagina < paginas ? `\n… mais ${total - pagina * porPagina}: chame de novo com pagina=${pagina + 1}.` : "";
    return ok(total === 0 ? "Nenhum chamado com esses filtros." : `${head}\n${itens.map(linha).join("\n")}${tail}`, {
      data: { total, pagina, porPagina, paginas, itens },
    });
  },
};

export const encerrarChamados: ToolDef<{ ids: string[]; motivo: string; avisarCliente?: boolean }> = {
  name: "encerrar_chamados",
  description:
    "Encerra (status Fechado) um ou VÁRIOS chamados de uma vez — ex.: limpeza de chamados já atendidos. EXECUTA NA HORA: SEMPRE mostre antes ao usuário a lista inteira (título, cliente, status atual e o motivo) e só chame depois do 'sim' dele. motivo é obrigatório e fica no histórico de cada chamado com quem encerrou e quando. Segue a mesma regra do botão da tela: chamado vai pra coluna final do kanban, a espera de confirmação do cliente é cancelada, o ClickUp é atualizado e a conversa do WhatsApp ligada recebe a marca de encerrado; chamado de cliente sem cliente vinculado é recusado (vincule o cliente na tela). NÃO pontua na gamificação (limpeza administrativa). Por padrão NÃO avisa o cliente; avisarCliente=true manda o aviso de encerramento no WhatsApp de quem acompanha pelo link, como a tela faz. Não apaga nada: reabre pela tela (↩ Reabrir chamado). Cada id é processado independente: a resposta lista o que foi encerrado, o que já estava encerrado (não duplica) e o que falhou com o motivo (id inexistente, de outra empresa ou restrito). Até 100 ids; pegue-os com listar_chamados.",
  input_schema: {
    type: "object",
    properties: {
      ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100 },
      motivo: { type: "string", description: "Ex.: 'já atendido, conferido em 21/12'" },
      avisarCliente: { type: "boolean", description: "Padrão false." },
    },
    required: ["ids", "motivo"],
  },
  mutating: true,
  confirm: true,
  summarize: (i) => `Encerrar ${i.ids?.length ?? 0} chamado(s) — motivo: ${i.motivo ?? "?"}${i.avisarCliente ? " (avisando o cliente)" : ""}`,
  run: async (input, ctx) => {
    const motivo = (input.motivo ?? "").trim();
    if (motivo.length < 3) return fail("Informe o motivo do encerramento (ex.: 'já atendido, conferido em 21/12').");
    const ids = Array.isArray(input.ids) ? input.ids.filter((s) => typeof s === "string" && s.trim()) : [];
    if (!ids.length) return fail("Passe ao menos um id de chamado (pegue com listar_chamados).");
    if (ids.length > 100) return fail("Máximo de 100 chamados por vez.");

    const res = await setTicketsStatus({
      actor: { userId: ctx.userId, userName: ctx.userName, role: ctx.role, companyId: ctx.companyId },
      ticketIds: ids,
      to: "CLOSED",
      reason: motivo,
      channel: `assistente (${ctx.channel})`,
      notifyClient: !!input.avisarCliente,
    });

    const encerrados = res.filter((r) => r.result === "changed");
    const jaEstavam = res.filter((r) => r.result === "unchanged");
    const falharam = res.filter((r) => r.result === "failed");
    const parts = [
      `${encerrados.length} encerrado(s), ${jaEstavam.length} já estava(m) encerrado(s), ${falharam.length} falha(s).`,
      ...encerrados.map((r) => `✓ ${r.title} (era ${TICKET_STATUS_LABEL[r.from] ?? r.from}) · id=${r.id}`),
      ...jaEstavam.map((r) => `= ${r.title} já estava encerrado · id=${r.id}`),
      ...falharam.map((r) => `✗ ${r.title ? `${r.title} · ` : ""}id=${r.id}: ${r.reason}`),
    ];
    if (encerrados.length) parts.push("Pra desfazer: abra o chamado e use ↩ Reabrir chamado.");
    return ok(parts.join("\n"), {
      data: {
        encerrados: encerrados.map((r) => ({ id: r.id, titulo: r.title, statusAnterior: r.from })),
        jaEncerrados: jaEstavam.map((r) => ({ id: r.id, titulo: r.title })),
        falhas: falharam.map((r) => ({ id: r.id, titulo: r.title ?? null, motivo: r.reason })),
      },
    });
  },
};

export const chamadosTools: ToolDef[] = [listarChamados, encerrarChamados];
