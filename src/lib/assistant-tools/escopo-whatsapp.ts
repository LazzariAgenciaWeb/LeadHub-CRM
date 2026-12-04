import type { Prisma } from "@/generated/prisma";
import { getUserPermissions } from "@/lib/user-permissions";
import { getHiddenInstanceIds, conversationVisibilityAnd } from "@/lib/whatsapp-visibility";
import type { ToolContext } from "./types";

/**
 * O que do WhatsApp este usuário pode ler pelo assistente — as MESMAS duas
 * travas da caixa na tela:
 *
 *   1. INSTÂNCIA PRIVADA: número pessoal rodando no GoHub (ownerUserId) só
 *      aparece pro dono — escondido até de admin. Esquecer isso numa leitura é
 *      vazamento de conversa pessoal, e conversa individual é exatamente onde
 *      isso mora.
 *   2. SETOR: usuário que não é admin só vê as instâncias dos setores dele.
 *
 * Toda ferramenta que lê conversa ou mensagem passa por aqui, nas duas pontas:
 * na conversa (convAnd) e na mensagem (msgWhere) — porque a conversa é única
 * por telefone, mas as mensagens dela podem ter vindo por instâncias
 * diferentes, inclusive uma privada.
 */
export type EscopoWhatsapp = {
  /** Instâncias privadas de OUTRA pessoa — nunca aparecem. */
  escondidas: string[];
  /** null = sem restrição de setor; array = só estas instâncias. */
  permitidas: string[] | null;
};

export async function escopoWhatsapp(ctx: ToolContext): Promise<EscopoWhatsapp> {
  // Os helpers da tela leem session.user — monta a mesma forma a partir do contexto.
  const sessao = { user: { id: ctx.userId, role: ctx.role, companyId: ctx.companyId } };
  const [escondidas, perms] = await Promise.all([
    getHiddenInstanceIds(sessao),
    getUserPermissions(sessao),
  ]);
  return { escondidas, permitidas: perms && !perms.isAdmin ? perms.instanceIds : null };
}

/** Usuário de setor sem nenhuma instância liberada não lê nada. */
export function semAcesso(e: EscopoWhatsapp): boolean {
  return e.permitidas !== null && e.permitidas.length === 0;
}

export const MSG_SEM_ACESSO =
  "Seu usuário não tem nenhuma instância de WhatsApp liberada. Peça pro ADMIN vincular uma instância ao seu setor.";

/** Fragmentos de AND pro where de Conversation (bloqueadas também ficam de fora). */
export function convAnd(e: EscopoWhatsapp): Prisma.ConversationWhereInput[] {
  const and = conversationVisibilityAnd({ hiddenIds: e.escondidas }) as Prisma.ConversationWhereInput[];
  // Conversa sem instância gravada (antiga) fica de fora pra quem tem
  // restrição de setor: não dá pra provar que ela é do setor dele.
  if (e.permitidas) and.push({ instanceId: { in: e.permitidas } });
  return and;
}

/** Filtro de Message: tira as mensagens que vieram por instância que ele não vê. */
export function msgWhere(e: EscopoWhatsapp): Prisma.MessageWhereInput {
  const and: Prisma.MessageWhereInput[] = [];
  if (e.escondidas.length) {
    and.push({ OR: [{ instanceId: null }, { instanceId: { notIn: e.escondidas } }] });
  }
  if (e.permitidas) and.push({ instanceId: { in: e.permitidas } });
  return and.length ? { AND: and } : {};
}
