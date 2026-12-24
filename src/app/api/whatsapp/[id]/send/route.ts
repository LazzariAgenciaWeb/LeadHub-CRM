import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { evolutionSendText, evolutionSendMedia, evolutionSendAudio } from "@/lib/evolution";
import { upsertConversation, resolveOwnExternalId } from "@/lib/whatsapp";
import { assertModule } from "@/lib/billing";
import { enforceSendGuards, releaseQuota } from "@/lib/whatsapp-guard";
import { assertCanUseInstance } from "@/lib/whatsapp-send-auth";
import { ActivityType } from "@/generated/prisma";

// POST /api/whatsapp/[id]/send
// Body: { phone: string, text: string }
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  // fix A3 — gate de módulo whatsapp
  const gate = await assertModule(session, "whatsapp");
  if (!gate.ok) return gate.response;

  const { id } = await params;
  const userRole = (session.user as any).role;

  const instance = await prisma.whatsappInstance.findUnique({
    where: { id },
    include: { company: { select: { modoAtendimento: true } } },
  });
  if (!instance) return NextResponse.json({ error: "Instância não encontrada" }, { status: 404 });

  // Empresa + setor + instância privada. A tela já filtra a lista, mas até
  // aqui a rota aceitava qualquer instanceId da empresa (incluindo o número
  // pessoal de um colega) pra quem chamasse a API direto.
  const instAuth = await assertCanUseInstance(session, instance);
  if (!instAuth.ok) {
    return NextResponse.json({ error: instAuth.error }, { status: instAuth.status });
  }

  // Gate de modo: em VISAO a empresa não envia mensagens pelo painel.
  // SUPER_ADMIN passa (admin do sistema fazendo manutenção/troubleshoot).
  if (userRole !== "SUPER_ADMIN" && instance.company?.modoAtendimento === "VISAO") {
    return NextResponse.json(
      { error: "Empresa em modo Visão (somente leitura). Envie pelo WhatsApp do celular." },
      { status: 403 }
    );
  }

  const userId = (session.user as any).id as string | undefined;
  const {
    phone,
    text,
    quotedExternalId,
    quotedBody,
    quotedFromMe,
    // Menções em grupo — números (só dígitos) dos participantes marcados.
    mentioned,
    // Mídia opcional. Quando presente, `text` vira caption.
    media,            // base64 puro (sem prefixo data:...) — ou com prefixo, o helper limpa
    mediaMimeType,    // ex: "image/jpeg"
    mediaType,        // "image" | "video" | "document" (default "image")
    fileName,         // só usado pra mediaType="document"
  } = await req.json();

  const hasMedia = typeof media === "string" && media.length > 0 && typeof mediaMimeType === "string";
  if (!phone) {
    return NextResponse.json({ error: "phone é obrigatório" }, { status: 400 });
  }
  if (!hasMedia && !text) {
    return NextResponse.json({ error: "text é obrigatório quando não há mídia" }, { status: 400 });
  }

  const quoted = quotedExternalId
    ? { externalId: quotedExternalId, body: quotedBody ?? "", fromMe: quotedFromMe ?? false }
    : null;

  // fix 7a/7b/7c — defesas anti-banimento (throttle, limite diário, cold msg)
  const guard = await enforceSendGuards({
    instanceId:        id,
    instanceCreatedAt: instance.createdAt,
    companyId:         instance.companyId,
    phone,
    userRole,
  });
  if (!guard.ok) {
    return NextResponse.json({ error: guard.error }, { status: guard.status });
  }

  try {
    const instanceToken = (instance as any).instanceToken as string | null | undefined;
    const isAudio = hasMedia && mediaType === "audio";
    const result = isAudio
      // Áudio gravado no compositor → mensagem de VOZ (PTT), endpoint próprio.
      ? await evolutionSendAudio(instance.instanceName, phone, media, instanceToken, quoted)
      : hasMedia
      ? await evolutionSendMedia(
          instance.instanceName,
          phone,
          {
            media,
            mediatype: (mediaType === "video" || mediaType === "document" ? mediaType : "image") as
              | "image"
              | "video"
              | "document",
            mimetype: mediaMimeType,
            caption: text || null,
            fileName: fileName ?? null,
          },
          instanceToken,
          quoted
        )
      : await evolutionSendText(
          instance.instanceName, phone, text, instanceToken, quoted,
          Array.isArray(mentioned) ? mentioned : null,
        );

    // Extrair externalId do retorno da Evolution (múltiplos paths por segurança)
    const externalId: string =
      result?.key?.id ??
      result?.id ??
      `out-${Date.now()}`;

    console.log(`[Send] externalId=${externalId} result.key.id=${result?.key?.id} result.id=${result?.id}`);

    // Só pro documento: guarda { key, message } do retorno da Evolution — é o
    // que evolutionGetMediaBase64 precisa pra buscar o arquivo depois (o
    // binário não fica no banco). Sanitizado: qualquer campo com blob grande
    // é removido antes de gravar, pra não reintroduzir o base64 pelos fundos.
    const sendRawPayload = (() => {
      if (!hasMedia || mediaType !== "document") return null;
      const key = result?.key;
      const msg = result?.message;
      if (!key || !msg) return null;
      try {
        const clone = JSON.parse(JSON.stringify({ key, message: msg }), (_k, v) =>
          typeof v === "string" && v.length > 4096 ? undefined : v,
        );
        return clone?.message ? clone : null;
      } catch {
        return null;
      }
    })();

    // Phone para salvar a mensagem: usar o phone da conversa (parâmetro recebido) para manter
    // consistência com as demais mensagens do histórico.
    // canonicalPhone (do remoteJid da Evolution) é usado apenas para lookup de lead, pois pode
    // ter formato diferente (com/sem DDI 55) do que está armazenado no banco.
    // @lid = identificador anônimo do WhatsApp Business — manter JID inteiro, não extrair dígitos.
    const rawJid: string | undefined = result?.key?.remoteJid;
    const canonicalPhone =
      rawJid && !rawJid.includes("@g.us") && !rawJid.includes("@lid")
        ? rawJid.replace("@s.whatsapp.net", "").replace(/\D/g, "")
        : phone;

    // Para salvar a mensagem: manter o phone original (formato da conversa no banco)
    // Exceção: nova conversa sem histórico → usar canonicalPhone para ter o formato
    // que a Evolution usará nas mensagens inbound (evita conversa duplicada).
    const existingCount = (phone.includes("@g.us") || phone.includes("@lid")) ? 1 : await prisma.message.count({
      where: { phone, companyId: instance.companyId },
    });
    const phoneForStorage = existingCount > 0 ? phone : canonicalPhone;

    // Texto a salvar no Message.body — caption se houver; senão um placeholder
    // descritivo conforme o tipo de mídia (mesma convenção da recepção via webhook).
    const placeholder = hasMedia
      ? (mediaType === "audio" ? "🎤 Áudio" : mediaType === "video" ? "[vídeo]" : mediaType === "document" ? "[documento]" : "[imagem]")
      : "";
    const bodyToStore = text || placeholder;

    // Upsert da Conversation — fonte da verdade do status de atendimento
    const conv = await upsertConversation({
      companyId: instance.companyId,
      phone: phoneForStorage,
      direction: "OUTBOUND",
      body: bodyToStore,
      instanceId: id,
    });

    // Retorno humano: se a conversa estava "Aguardando retorno" (SCHEDULED) e o
    // atendente enviou uma mensagem pelo painel, considera o retorno CUMPRIDO.
    // (A regra pura mantém SCHEDULED no OUTBOUND pra follow-ups automáticos não
    // quebrarem o agendamento — aqui é uma ação humana explícita de retornar.)
    // Sai de SCHEDULED → WAITING_CUSTOMER e limpa o agendamento (calendário/filtro).
    let returnFulfilled = false;
    if (conv.previousStatus === "SCHEDULED") {
      returnFulfilled = true;
      const now = new Date();
      await prisma.conversation.update({
        where: { id: conv.id },
        data: {
          status: "WAITING_CUSTOMER",
          statusUpdatedAt: now,
          scheduledReturnAt: null,
          returnNote: null,
        },
      }).catch(() => {/* não crítico */});
      await prisma.lead.updateMany({
        where: { conversationId: conv.id },
        data: { expectedReturnAt: null, attendanceStatus: "IN_PROGRESS" },
      }).catch(() => {/* não crítico */});
      await prisma.activity.create({
        data: {
          type: ActivityType.STATUS_CHANGED,
          body: "Retorno realizado pelo atendente — agendamento encerrado",
          conversationId: conv.id,
          companyId: instance.companyId,
        },
      }).catch(() => {/* não crítico */});
    }

    // Save the sent message locally.
    // ack=1 (SERVER_ACK): a Evolution já confirmou que recebeu — mensagem está ao menos
    // no servidor. O webhook MESSAGES_UPDATE depois eleva pra 2 (entregue) e 3 (lido).
    // Pendente (ack=0) só faria sentido se a chamada acima tivesse falhado, e nesse caso
    // entraríamos no catch.
    const saved = await prisma.message.create({
      data: {
        externalId: await resolveOwnExternalId(externalId, instance.companyId),
        body: bodyToStore,
        direction: "OUTBOUND",
        phone: phoneForStorage,
        instanceId: id,
        companyId: instance.companyId,
        conversationId: conv.id,
        ack: 1,
        sentByUserId: userId ?? null,
        ...(hasMedia && mediaType === "document"
          ? {
              // DOCUMENTO: só o metadado. O binário NÃO entra no Postgres —
              // um contrato de 8MB em base64 aqui é o OOM que já custou caro.
              // "Baixar" no painel busca na Evolution na hora, usando o
              // rawPayload abaixo (key + message = mediaKey/directPath, o que
              // ela precisa pra descriptografar).
              mediaType: mediaMimeType,
              fileName: fileName ?? "arquivo",
              fileSize: Math.round(media.replace(/^data:[^;]+;base64,/, "").length * 0.75),
              ...(sendRawPayload ? { rawPayload: sendRawPayload as any } : {}),
            }
          : hasMedia
          ? {
              // Mesma convenção da recepção: base64 puro (sem prefixo data:) no DB.
              // É servido por /api/whatsapp/messages/[id]/media com Content-Type.
              mediaBase64: media.replace(/^data:[^;]+;base64,/, ""),
              mediaType: mediaMimeType,
            }
          : {}),
        ...(quoted ? { quotedId: quotedExternalId, quotedBody: quotedBody ?? null } : {}),
      },
      include: { instance: { select: { instanceName: true } }, campaign: { select: { id: true, name: true } } },
    });

    // Atendente respondeu pelo painel → agente autônomo desta conversa cala.
    // fire-and-forget; só sai de ACTIVE (OFF/PAUSED continuam como estão).
    void import("@/lib/auto-agent").then(({ pauseBot }) => pauseBot(conv.id)).catch(() => {});

    // Gamificação — NÃO roda mais aqui. Toda pontuação ligada a mensagens
    // (resposta rápida, primeira resposta, ajuda exército, badges de grupo,
    // easter eggs noturnos) é processada em batch pelo cron diário
    // (runDailyMessageScoring) — evita sobrecarregar o banco a cada mensagem
    // enviada e garante 1 evento por (user, dia) ao invés de N por turno.

    // Para grupos e @lid não há lead vinculado — pular atualização de atendimento
    if (!canonicalPhone.includes("@g.us") && !canonicalPhone.includes("@lid")) {
      // Vincula o lead à conversa (se existir e ainda não estiver vinculado)
      const lead = await prisma.lead.findFirst({
        where: { phone: { in: [phone, canonicalPhone] }, companyId: instance.companyId },
        orderBy: { createdAt: "desc" },
      });
      if (lead && lead.conversationId !== conv.id) {
        await prisma.lead.update({
          where: { id: lead.id },
          data: { conversationId: conv.id },
        }).catch(() => {/* não crítico */});
      }
    }

    // Strip mediaBase64 da resposta (pode ser >500KB) e expõe `hasMedia: true`
    // pro front renderizar via /api/whatsapp/messages/[id]/media — mesmo padrão
    // do listing e do ticket endpoint.
    const { mediaBase64: _drop, ...rest } = saved as any;
    return NextResponse.json({ ok: true, message: { ...rest, hasMedia: !!_drop }, returnFulfilled });
  } catch (err: any) {
    // fix 7b — devolve a quota consumida quando a Evolution falha; o limite
    // diário só conta sucessos, evitando "queimar" envios pra cliente com
    // problema de conectividade.
    await releaseQuota(id);
    // Traduz erros técnicos da Evolution em algo acionável pro atendente.
    const raw = String(err?.message ?? "");
    const friendly = /connection closed/i.test(raw)
      ? "A conexão do WhatsApp caiu no momento do envio (a instância está reconectando). Aguarde alguns segundos e tente de novo — se persistir, reconecte a instância em Configurações → Instâncias WhatsApp."
      : raw;
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
}
