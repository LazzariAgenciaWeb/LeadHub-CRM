import { randomBytes } from "crypto";
import { prisma } from "./prisma";
import { ActivityType, type Prisma, type TicketStatus } from "@/generated/prisma";
import { loadTicketStages, syncStageStatus, isFinalStatus } from "./ticket-stages";
import { confirmDeadline } from "./ticket-confirm";
import { getClickupSettings, syncTicketToClickup } from "./clickup";
import { createConversationEvent } from "./conversation-events";
import { notifyClientOnTicketClose } from "./ticket-notify";
import { getViewer, canSeeTicket } from "./visibility";
import { getUserPermissions } from "./user-permissions";

/**
 * Mudança de STATUS do chamado — a regra que a tela (PATCH /api/tickets/[id])
 * e o assistente/MCP (encerrar_chamados) seguem.
 *
 *   planTicketStatusChange → etapa ↔ status, "defina o cliente antes", espera
 *                            de confirmação do cliente (entra/sai de Resolvido)
 *   statusChangedActivity  → a linha no histórico do chamado
 *   announceTicketFinal    → bolha na conversa do WhatsApp + aviso ao cliente
 *   setTicketsStatus       → tudo junto, em lote, com o escopo de acesso da tela
 *
 * Encerrar não apaga nada: é status CLOSED + coluna final do kanban. Reabrir é
 * o mesmo caminho com IN_PROGRESS (o "↩ Reabrir chamado" da tela).
 */

export const TICKET_STATUS_LABEL: Record<string, string> = {
  OPEN: "Aberto", IN_PROGRESS: "Em andamento", RESOLVED: "Resolvido", CLOSED: "Fechado",
};

export type StatusPlan =
  | { ok: false; code: "CLIENT_REQUIRED"; error: string }
  | {
      ok: true;
      status?: TicketStatus;
      ticketStage?: string | null;
      /** Campos da confirmação do cliente (lib/ticket-confirm) a gravar junto. */
      confirmData: Record<string, unknown>;
      /** Entrando em Resolvido: o cliente vai confirmar pelo link. */
      resolving: boolean;
    };

/** Completa status/etapa pedidos e aplica as travas da regra. */
export async function planTicketStatusChange(args: {
  companyId: string;
  type: string;
  current: { status: TicketStatus; ticketStage: string | null };
  next: { status?: TicketStatus; ticketStage?: string | null };
  /** Cliente que o chamado terá depois da mudança. */
  clientCompanyId: string | null;
}): Promise<StatusPlan> {
  const { companyId, type, current, next } = args;
  // Etapa e status andam juntos (lib/ticket-stages): arrastar pra "Resolvido"
  // conclui de verdade, e "Resolver" leva o card pra coluna final.
  const synced = next.status !== undefined || next.ticketStage !== undefined
    ? syncStageStatus({ stages: await loadTicketStages(companyId), current, next })
    : {};
  const status = (next.status ?? synced.status) as TicketStatus | undefined;
  const ticketStage = next.ticketStage !== undefined ? next.ticketStage : synced.ticketStage;

  // Chamado de cliente só conclui com o cliente definido — senão some da
  // lista sem ninguém saber de quem era. Tarefa interna não tem cliente.
  if (type === "SUPPORT" && isFinalStatus(status) && !isFinalStatus(current.status) && !args.clientCompanyId) {
    return { ok: false, code: "CLIENT_REQUIRED", error: "Defina o cliente antes de concluir o chamado." };
  }

  // Confirmação do cliente (lib/ticket-confirm): chamado de cliente resolvido
  // espera ele confirmar pelo link até +3 dias úteis. Sair de "Resolvido"
  // (reabrir, ou a equipe fechar direto) cancela a espera.
  const resolving = status === "RESOLVED" && current.status !== "RESOLVED" && type === "SUPPORT";
  const leavingResolved = status !== undefined && status !== "RESOLVED" && current.status === "RESOLVED";
  const confirmData = resolving
    ? {
        confirmDueAt: await confirmDeadline(companyId),
        confirmedAt: null, confirmedByName: null, autoClosedAt: null,
        rating: null, ratingComment: null, ratedAt: null, ratedByName: null,
      }
    : leavingResolved ? { confirmDueAt: null } : {};

  return { ok: true, status, ticketStage, confirmData, resolving };
}

/** Linha "Fulano alterou status: A → B" do histórico do chamado. */
export function statusChangedActivity(actorName: string | undefined, from: string, to: string, extra?: { reason?: string; channel?: string }) {
  const suffix = [
    extra?.channel ? `via ${extra.channel}` : "",
    extra?.reason ? `motivo: ${extra.reason}` : "",
  ].filter(Boolean).join(" · ");
  return {
    type: ActivityType.STATUS_CHANGED,
    body: `${actorName ?? "Usuário"} alterou status: ${TICKET_STATUS_LABEL[from] ?? from} → ${TICKET_STATUS_LABEL[to] ?? to}${suffix ? ` (${suffix})` : ""}`,
    meta: { from, to, ...(extra?.reason ? { reason: extra.reason } : {}), ...(extra?.channel ? { channel: extra.channel } : {}) },
  };
}

/**
 * Chamado chegou em Resolvido/Fechado: bolha na timeline da conversa do
 * WhatsApp ligada a ele e, se o cliente acompanha pelo link e `notifyClient`,
 * o aviso no WhatsApp dele. Fire-and-forget. Só chame na transição real.
 */
export function announceTicketFinal(args: {
  ticketId: string; companyId: string; title: string;
  phone: string | null; publicToken: string | null; confirmDueAt: Date | null;
  status: "RESOLVED" | "CLOSED";
  userId?: string | null; userName?: string | null;
  notifyClient: boolean;
}): void {
  const { ticketId, companyId, title, phone, publicToken, status } = args;
  if (!phone) return;
  void createConversationEvent({
    companyId,
    phone,
    type:       "TICKET_CLOSED",
    message:    `Chamado #${ticketId.slice(-6)} ${status === "RESOLVED" ? "resolvido" : "fechado"}: ${title}`,
    authorId:   args.userId ?? undefined,
    authorName: args.userName ?? null,
    meta:       { ticketId },
  });
  // Link pode ter acabado de nascer (resolvido pede confirmação).
  if (args.notifyClient && publicToken) {
    void notifyClientOnTicketClose({
      ticketId, companyId, phone, title, status, publicToken,
      confirmDueAt: args.confirmDueAt,
      userId:       args.userId ?? null,
    });
  }
}

// ─── Lote (assistente/MCP) ──────────────────────────────────────────────────

export type StatusActor = { userId: string; userName: string; role: string; companyId: string };

export type StatusOutcome =
  | { id: string; result: "changed"; title: string; from: TicketStatus; to: TicketStatus }
  | { id: string; result: "unchanged"; title: string; status: TicketStatus }
  | { id: string; result: "failed"; title?: string; reason: string };

/**
 * Muda o status de vários chamados, cada um independente (um que falha não
 * derruba os outros). Mesmo escopo da tela: só chamados da empresa do ator,
 * visíveis a ele (aberto/restrito), com permissão de chamados.
 *
 * Diferenças conscientes em relação a um clique na tela:
 *  - NÃO pontua na gamificação: é limpeza administrativa em lote; pontuar
 *    viraria jeito de inflar ranking. (Encerrar = CLOSED, que já não dá o
 *    ponto de "resolvido" nem na tela.)
 *  - Avisa o cliente só se `notifyClient` — a tela sempre avisa quem acompanha
 *    pelo link; num lote de chamados já atendidos isso vira spam.
 */
export async function setTicketsStatus(args: {
  actor: StatusActor;
  ticketIds: string[];
  to: "CLOSED" | "IN_PROGRESS";
  reason?: string;
  channel?: string;
  notifyClient?: boolean;
}): Promise<StatusOutcome[]> {
  const { actor, to } = args;
  const session = { user: { id: actor.userId, role: actor.role, companyId: actor.companyId } };
  const ids = [...new Set(args.ticketIds.map((s) => s.trim()).filter(Boolean))];

  const perms = await getUserPermissions(session);
  if (!perms || (!perms.isAdmin && !perms.canViewTickets)) {
    return ids.map((id) => ({ id, result: "failed" as const, reason: "sem permissão de chamados" }));
  }
  const viewer = await getViewer(session);

  const tickets = await prisma.ticket.findMany({
    where: { id: { in: ids }, companyId: actor.companyId },
    select: {
      id: true, title: true, status: true, ticketStage: true, type: true, clientCompanyId: true,
      isInternal: true, visibility: true, setorId: true, assigneeId: true, createdById: true,
      phone: true, publicToken: true, clickupTaskId: true, priority: true,
      accessUsers: { select: { userId: true } },
    },
  });
  const byId = new Map(tickets.map((t) => [t.id, t]));

  let clickup: Awaited<ReturnType<typeof getClickupSettings>> | undefined;
  const out: StatusOutcome[] = [];

  for (const id of ids) {
    const t = byId.get(id);
    // Chamado interno da plataforma (isInternal) só o SUPER_ADMIN vê — igual à lista da tela.
    if (!t || (t.isInternal && actor.role !== "SUPER_ADMIN")) {
      out.push({ id, result: "failed", reason: "chamado não encontrado nesta empresa" });
      continue;
    }
    if (!canSeeTicket(viewer, { ...t, accessUserIds: t.accessUsers.map((a) => a.userId) })) {
      out.push({ id, result: "failed", title: t.title, reason: "chamado restrito: você não tem acesso a ele" });
      continue;
    }
    const alreadyThere = to === "CLOSED" ? t.status === "CLOSED" : !isFinalStatus(t.status);
    if (alreadyThere) {
      out.push({ id, result: "unchanged", title: t.title, status: t.status });
      continue;
    }

    const plan = await planTicketStatusChange({
      companyId: actor.companyId, type: t.type,
      current: { status: t.status, ticketStage: t.ticketStage },
      next: { status: to },
      clientCompanyId: t.clientCompanyId,
    });
    if (!plan.ok) {
      out.push({ id, result: "failed", title: t.title, reason: `${plan.error} (chamado de cliente sem cliente vinculado)` });
      continue;
    }

    const newToken = plan.resolving && !t.publicToken ? randomBytes(18).toString("base64url") : null;
    // Claim pelo status lido: se alguém mexeu no meio, não sobrescreve.
    const r = await prisma.ticket.updateMany({
      where: { id, status: t.status },
      data: {
        status: plan.status,
        ...plan.confirmData,
        ...(plan.ticketStage !== undefined ? { ticketStage: plan.ticketStage ?? null } : {}),
        ...(newToken ? { publicToken: newToken } : {}),
      },
    });
    if (!r.count) {
      out.push({ id, result: "failed", title: t.title, reason: "o chamado mudou enquanto isso; confira e tente de novo" });
      continue;
    }

    const activities: { type: ActivityType; body: string; meta: Record<string, unknown> }[] = [statusChangedActivity(actor.userName, t.status, to, { reason: args.reason, channel: args.channel })];
    if (plan.ticketStage !== undefined && plan.ticketStage !== t.ticketStage) {
      activities.push({
        type: ActivityType.STAGE_CHANGED,
        body: `${actor.userName} mudou etapa: ${t.ticketStage ?? "—"} → ${plan.ticketStage ?? "—"}`,
        meta: { from: t.ticketStage, to: plan.ticketStage },
      });
    }
    await prisma.activity.createMany({
      data: activities.map((a) => ({
        type: a.type, body: a.body, meta: a.meta as Prisma.InputJsonValue,
        authorId: actor.userId, authorName: actor.userName,
        ticketId: id, companyId: actor.companyId,
      })),
    }).catch(() => { /* não crítico */ });

    // Espelho no ClickUp (mesmo sync de status da tela). Best-effort.
    if (t.clickupTaskId) {
      if (clickup === undefined) clickup = await getClickupSettings(actor.companyId).catch(() => null);
      if (clickup) {
        await syncTicketToClickup({
          settings: clickup, ticketId: id, existingClickupTaskId: t.clickupTaskId,
          title: t.title, priority: t.priority, status: to,
        }).catch(() => null);
      }
    }

    if (isFinalStatus(to)) {
      announceTicketFinal({
        ticketId: id, companyId: actor.companyId, title: t.title,
        phone: t.phone, publicToken: newToken ?? t.publicToken,
        confirmDueAt: (plan.confirmData.confirmDueAt as Date | null | undefined) ?? null,
        status: to as "RESOLVED" | "CLOSED",
        userId: actor.userId, userName: actor.userName,
        notifyClient: !!args.notifyClient,
      });
    }

    out.push({ id, result: "changed", title: t.title, from: t.status, to });
  }
  return out;
}
