/**
 * whatsapp-send-auth.ts
 *
 * Quem pode ENVIAR por uma instância. Até aqui essa regra só existia na tela:
 * o /whatsapp lista as instâncias filtradas por setor e esconde as privadas,
 * mas as rotas de envio e de agendamento aceitavam qualquer instanceId da
 * empresa. Na prática, um atendente que soubesse o id mandava mensagem por uma
 * instância de outro setor — ou pelo número PESSOAL de um colega.
 *
 * Regras (mesmas da visibilidade, em src/lib/whatsapp-visibility.ts):
 *   - instância de outra empresa  → nega (SUPER_ADMIN passa);
 *   - instância PRIVADA (ownerUserId) → só o dono, inclusive pra SUPER_ADMIN,
 *     que é o ponto de ter número pessoal rodando aqui;
 *   - CLIENT (atendente) → só as instâncias dos setores dele. ADMIN da empresa
 *     e SUPER_ADMIN não têm restrição de setor.
 */

import { getUserPermissions } from "./user-permissions";

export interface SendAuthInstance {
  id: string;
  companyId: string;
  ownerUserId?: string | null;
}

export type SendAuthResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

export async function assertCanUseInstance(
  session: any,
  instance: SendAuthInstance,
): Promise<SendAuthResult> {
  const role = session?.user?.role as string | undefined;
  const userId = session?.user?.id as string | undefined;
  const userCompanyId = session?.user?.companyId as string | undefined;

  if (!userId) return { ok: false, status: 401, error: "Não autorizado" };

  // Instância privada: só o dono envia por ela — nem admin da empresa, nem
  // SUPER_ADMIN. É o contrato do número pessoal.
  if (instance.ownerUserId && instance.ownerUserId !== userId) {
    return {
      ok: false,
      status: 403,
      error: "Esta instância é privada — só o dono dela pode enviar mensagens.",
    };
  }

  if (role === "SUPER_ADMIN") return { ok: true };

  if (instance.companyId !== userCompanyId) {
    return { ok: false, status: 403, error: "Não autorizado" };
  }

  const perms = await getUserPermissions(session);
  if (!perms) return { ok: false, status: 403, error: "Não autorizado" };
  if (perms.isAdmin) return { ok: true };

  // CLIENT: instanceIds é a união dos setores dele. null nunca acontece aqui
  // (só admin tem null), mas tratamos como "sem restrição" por segurança de tipo.
  if (perms.instanceIds === null) return { ok: true };
  if (!perms.instanceIds.includes(instance.id)) {
    return {
      ok: false,
      status: 403,
      error: "Você não tem acesso a esta instância do WhatsApp. Fale com o administrador pra incluí-la no seu setor.",
    };
  }

  return { ok: true };
}
