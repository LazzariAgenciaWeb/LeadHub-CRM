import { prisma } from "./prisma";
import { evolutionSendText } from "./evolution";
import { upsertConversation, resolveOwnExternalId } from "./whatsapp";
import { SYSTEM_TIMEZONE } from "./business-hours";
import { resolveGroupInstanceId } from "./approval";
import { deliverScheduledMessage } from "./scheduled-send";

// Notifica o cliente no WhatsApp quando o chamado que ele acompanha muda
// pra status final (RESOLVED/CLOSED). Fire-and-forget: erros são logados,
// não bloqueiam o PATCH do chamado.
//
// Só dispara quando o PATCH chamador identifica:
//   - ticket.phone existe (chamado tem WhatsApp vinculado)
//   - ticket.publicToken existe (cliente optou por acompanhar)
//   - transição real de status pra RESOLVED/CLOSED (não reenvia se já estava)
//
// Escolhe a instância pela Conversation.instanceId do phone; fallback: primeira
// WhatsappInstance ativa da empresa. Grava Message pra aparecer no histórico
// da conversa (mesma convenção do endpoint /api/whatsapp/[id]/send).
export async function notifyClientOnTicketClose(args: {
  ticketId:    string;
  companyId:   string;
  phone:       string;
  title:       string;
  status:      "RESOLVED" | "CLOSED";
  publicToken: string;
  /** Resolvido esperando o cliente confirmar (lib/ticket-confirm): o texto pede a confirmação. */
  confirmDueAt?: Date | null;
  userId?:     string | null;
}): Promise<{ sent: boolean; reason?: string }> {
  const { ticketId, companyId, phone, title, status, publicToken, confirmDueAt, userId } = args;

  try {
    const conv = await prisma.conversation.findFirst({
      where:   { phone, companyId },
      select:  { id: true, instanceId: true },
      orderBy: { updatedAt: "desc" },
    });

    let instanceId = conv?.instanceId ?? null;
    if (!instanceId) {
      const fallback = await prisma.whatsappInstance.findFirst({
        where:   { companyId },
        select:  { id: true },
        orderBy: { createdAt: "asc" },
      });
      instanceId = fallback?.id ?? null;
    }
    if (!instanceId) return { sent: false, reason: "sem instância WhatsApp na empresa" };

    const instance = await prisma.whatsappInstance.findUnique({
      where:  { id: instanceId },
      select: { instanceName: true, instanceToken: true },
    });
    if (!instance) return { sent: false, reason: "instância não encontrada" };

    const baseUrl = (process.env.NEXTAUTH_URL ?? "").replace(/\/$/, "");
    const link = baseUrl ? `${baseUrl}/acompanhar/${publicToken}` : `/acompanhar/${publicToken}`;
    const verbo = status === "RESOLVED" ? "resolvido" : "encerrado";
    const prazo = confirmDueAt
      ? confirmDueAt.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: SYSTEM_TIMEZONE })
      : null;
    const text = status === "RESOLVED" && prazo
      ? `✅ Resolvemos o seu chamado *${title}*.\n\n` +
        `Confirma pra gente que ficou tudo certo? É só tocar em “Sim, resolvido” aqui:\n${link}\n\n` +
        `Se ainda faltar algo, escreva pelo mesmo link que a gente continua. ` +
        `Sem resposta até ${prazo}, encerramos o chamado.`
      : `✅ Seu chamado *${title}* foi ${verbo}.\n\n` +
        `Se precisar rever o histórico ou reabrir, acompanhe por aqui:\n${link}`;

    const result = await evolutionSendText(
      instance.instanceName,
      phone,
      text,
      instance.instanceToken ?? null,
    );

    const externalId: string =
      (result as any)?.key?.id ?? (result as any)?.id ?? `out-${Date.now()}`;

    const convRef = conv ?? await upsertConversation({
      companyId, phone, direction: "OUTBOUND", body: text, instanceId,
    });

    await prisma.message.create({
      data: {
        externalId:     await resolveOwnExternalId(externalId, companyId),
        body:           text,
        direction:      "OUTBOUND",
        phone,
        instanceId,
        companyId,
        conversationId: convRef.id,
        ack:            1,
        sentByUserId:   userId ?? null,
      },
    }).catch((err) => {
      console.error("[TicketNotify] falha ao gravar Message local", err);
    });

    await prisma.activity.create({
      data: {
        type: "VALUE_CHANGED",
        body: `Cliente avisado no WhatsApp: chamado ${verbo}`,
        meta: { field: "notifyOnClose", channel: "whatsapp", status },
        authorId: userId ?? null,
        authorName: "Sistema",
        ticketId,
        companyId,
      },
    }).catch(() => { /* não crítico */ });

    return { sent: true };
  } catch (err) {
    console.error("[TicketNotify] falhou", err);
    return { sent: false, reason: (err as Error)?.message ?? "erro" };
  }
}

// ─── Alerta no grupo do cliente quando ELE abre chamado pelo GoHub ───────────
// O chamado aberto no portal (/meu-espaco) só aparecia na lista de Chamados e
// se perdia. Agora sai um aviso no grupo de WhatsApp do cliente — o mesmo das
// aprovações de peça (approvalGroupJid dos projetos); sem projeto com grupo,
// cai no grupo ligado ao cadastro do cliente (CompanyContact isGroup). O
// cliente vê que chegou e a equipe, que está no grupo, não esquece de olhar.
// Nunca lança: falha aqui não pode derrubar a abertura do chamado.

async function gruposDoClienteParaAlerta(clientCompanyId: string): Promise<string[]> {
  const projetos = await prisma.setorClickupList.findMany({
    where:  { clientCompanyId, status: { not: "CANCELADO" }, approvalGroupJid: { not: null } },
    select: { approvalGroupJid: true },
  });
  const jids = [...new Set(projetos.map((p) => p.approvalGroupJid!).filter(Boolean))];
  if (jids.length) return jids;
  const contatos = await prisma.companyContact.findMany({
    where:  { companyId: clientCompanyId, isGroup: true, phone: { contains: "@g.us" } },
    select: { phone: true },
  });
  return [...new Set(contatos.map((c) => c.phone).filter((p): p is string => !!p))];
}

export async function alertClientGroupOnNewTicket(args: {
  ticketId:        string;
  agencyId:        string;
  clientCompanyId: string;
  title:           string;
  category:        string;
  authorName:      string | null;
}): Promise<{ sent: number }> {
  const { ticketId, agencyId, clientCompanyId, title, category, authorName } = args;
  try {
    const grupos = await gruposDoClienteParaAlerta(clientCompanyId);
    if (grupos.length === 0) return { sent: 0 };

    const tipo = category === "Pedido" ? "pedido" : "chamado";
    const body = [
      `📩 *Novo ${tipo} aberto pelo GoHub*`,
      `*${title}*`,
      authorName ? `Aberto por ${authorName}.` : null,
      ``,
      `Recebemos aqui e a equipe já vai verificar. Respondemos por aqui ou pelo próprio chamado.`,
    ].filter((l) => l !== null).join("\n");

    let sent = 0;
    for (const jid of grupos) {
      const instanceId = await resolveGroupInstanceId(agencyId, jid);
      if (!instanceId) continue;
      const msg = await prisma.scheduledMessage.create({
        data: {
          companyId: agencyId, instanceId, phone: jid, body, sendAt: new Date(),
          kind: "ticket_opened", meta: { ticketId, clientCompanyId },
        },
      });
      if ((await deliverScheduledMessage(msg.id)) === "sent") sent++;
    }

    if (sent) {
      await prisma.activity.create({
        data: {
          type: "VALUE_CHANGED",
          body: `Alerta do chamado enviado no grupo de WhatsApp do cliente`,
          meta: { field: "groupAlertOnOpen", channel: "whatsapp", grupos: sent },
          authorName: "Sistema",
          ticketId,
          companyId: agencyId,
        },
      }).catch(() => { /* não crítico */ });
    }
    return { sent };
  } catch (err) {
    console.error("[TicketNotify] alerta no grupo falhou", err);
    return { sent: 0 };
  }
}
