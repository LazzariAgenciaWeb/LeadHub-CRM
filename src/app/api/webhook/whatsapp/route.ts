import { NextRequest, NextResponse } from "next/server";
import { processInboundMessage, upsertConversation, scopedExternalId } from "@/lib/whatsapp";
import { extractLinkPreview } from "@/lib/link-preview";
import { guardWebhook } from "@/lib/webhook-auth";

/**
 * POST /api/webhook/whatsapp
 *
 * Recebe eventos da Evolution API.
 * Configure este endpoint na sua instância da Evolution API.
 * URL: https://seu-dominio.com/api/webhook/whatsapp?token=$WHATSAPP_WEBHOOK_SECRET
 *
 * Hardening (fix 7d):
 *  - Exige token (env WHATSAPP_WEBHOOK_SECRET) na query/header. Em dev sem
 *    a env aceita warn-only.
 *  - Rate limit 200 req/min por IP (Evolution costuma mandar burst em
 *    reconexão).
 *
 * Eventos suportados:
 *   - messages.upsert (mensagem recebida)
 */
// Armazena os últimos payloads para diagnóstico (separados por tipo)
const recentPayloads: { ts: string; event: string; instance: string; skipped?: string; debug?: any }[] = [];
const recentAckPayloads: { ts: string; instance: string; debug: any }[] = [];
// Sinais processados (revoke / delete / reação) — visíveis no GET pra
// diagnosticar em prod sem acesso aos logs do container.
const recentSignals: { ts: string; kind: string; msgId?: string; detail?: string }[] = [];
function pushSignal(kind: string, msgId?: string, detail?: string) {
  recentSignals.unshift({ ts: new Date().toISOString(), kind, msgId, detail });
  if (recentSignals.length > 15) recentSignals.pop();
}

// Throttle de reconfiguração de webhook por instância. Sem isso, cada evento
// connection.update(open) disparava um POST /webhook/set de volta pra Evolution
// — durante tempestade de reconexão (5 instâncias piscando) isso martelava a
// Evolution justamente quando ela está frágil (pre-key timeout), realimentando
// o loop. O webhook precisa ser setado 1x, não a cada reconexão.
const lastWebhookReconfig = new Map<string, number>();
const WEBHOOK_RECONFIG_INTERVAL_MS = 30 * 60_000; // 30 min por instância

export async function POST(request: NextRequest) {
  // fix 7d — token + rate limit antes de qualquer processamento.
  // O limite roda DEPOIS da validação de token, ou seja só afeta tráfego já
  // autenticado (a nossa Evolution). Com 200/min o limite estrangulava
  // mensagens reais durante tempestades de reconexão (evento connection.update
  // em loop de conflito de sessão dispara centenas de webhooks/min de um único
  // IP). 6000/min (=100/s) absorve rajadas legítimas e ainda barra um runaway
  // absoluto caso o token vaze.
  const guarded = guardWebhook(request, {
    secretEnv: "WHATSAPP_WEBHOOK_SECRET",
    rateLimit: 6000,
  });
  if (!guarded.ok) return guarded.response;

  try {
    const body = await request.json();

    // Schema básico — payload da Evolution sempre tem event/instance/data.
    // Negar payload mal-formado evita criar Activity/Message lixo.
    if (!body || typeof body !== "object") {
      return NextResponse.json({ ok: false, error: "Payload inválido" }, { status: 400 });
    }

    // Estrutura padrão da Evolution API
    const event = body?.event;
    const instance = body?.instance;
    const data = body?.data;

    // Log para diagnóstico — aparece nos logs do servidor independente de serverless
    const logPhone = data?.key?.remoteJid ?? data?.remoteJid ?? "?";
    const logFromMe = data?.key?.fromMe ?? "?";
    // type: identifica o conteúdo (conversation, imageMessage, protocolMessage,
    // reactionMessage...) — essencial pra diagnosticar revoke/reação sem logs.
    const logType = data?.messageType ?? (data?.message ? Object.keys(data.message)[0] : undefined);
    console.log(`[Webhook WA] event=${event} instance=${instance} phone=${logPhone} fromMe=${logFromMe} type=${logType ?? "?"}`);
    recentPayloads.unshift({ ts: new Date().toISOString(), event: event ?? "?", instance: instance ?? "?", debug: { phone: logPhone, fromMe: logFromMe, type: logType } });
    if (recentPayloads.length > 15) recentPayloads.pop();

    if (!event || !instance || !data) {
      return NextResponse.json({ ok: false, error: "Payload inválido" }, { status: 400 });
    }

    const normalizedEvent = event.toLowerCase().replace(/_/g, ".");

    // CONNECTION_UPDATE → salvar telefone + garantir webhook configurado
    if (normalizedEvent === "connection.update") {
      const state = data?.state ?? data?.instance?.state;
      if (state === "open") {
        const { prisma } = await import("@/lib/prisma");
        const { evolutionSetWebhookEvents } = await import("@/lib/evolution");

        // Salvar telefone da instância (vem em me.id = "5511999@s.whatsapp.net")
        // Só salva se for um JID pessoal válido (@s.whatsapp.net), nunca @g.us ou @lid
        const meId: string | undefined = data?.me?.id ?? data?.instance?.owner;
        if (meId && meId.includes("@s.whatsapp.net")) {
          const phone = meId.replace("@s.whatsapp.net", "").replace(/\D/g, "");
          // Valida: telefone real tem entre 10 e 15 dígitos (nunca um ID interno longo)
          if (phone.length >= 10 && phone.length <= 15) {
            await prisma.whatsappInstance.updateMany({
              where: { instanceName: instance },
              data: { phone, status: "CONNECTED" },
            });
            console.log(`[Webhook WA] Instância ${instance} conectada com phone=${phone}`);
          } else {
            console.warn(`[Webhook WA] meId inválido ignorado para ${instance}: ${meId} → digits="${phone}" (${phone.length} dígitos)`);
            // Marca como CONNECTED sem alterar o telefone
            await prisma.whatsappInstance.updateMany({
              where: { instanceName: instance },
              data: { status: "CONNECTED" },
            });
          }
        } else if (meId) {
          console.warn(`[Webhook WA] meId sem @s.whatsapp.net ignorado para ${instance}: ${meId}`);
          await prisma.whatsappInstance.updateMany({
            where: { instanceName: instance },
            data: { status: "CONNECTED" },
          });
        }

        // Configurar webhook automaticamente para garantir que eventos sejam enviados
        // (cobre casos de nova instância ou reconexão após troca de servidor).
        // Throttled por instância (30 min) — antes rodava a CADA connection.update,
        // martelando a Evolution durante loops de reconexão.
        const nowReconfig = Date.now();
        const lastReconfig = lastWebhookReconfig.get(instance) ?? 0;
        if (nowReconfig - lastReconfig >= WEBHOOK_RECONFIG_INTERVAL_MS) {
          lastWebhookReconfig.set(instance, nowReconfig);
          try {
            const { buildWhatsappWebhookUrl } = await import("@/lib/webhook-auth");
            const baseUrl = process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") ?? "";
            if (baseUrl) {
              const webhookUrl = buildWhatsappWebhookUrl(baseUrl);
              // Buscar token da instância no banco
              const inst = await prisma.whatsappInstance.findFirst({
                where: { instanceName: instance },
                select: { instanceToken: true },
              });
              await evolutionSetWebhookEvents(instance, webhookUrl, (inst as any)?.instanceToken ?? null);
              console.log(`[Webhook WA] Webhook reconfigurado para ${instance} → ${webhookUrl}`);
            }
          } catch (webhookErr) {
            // Não bloqueia o fluxo — apenas loga. Libera o throttle pra tentar
            // de novo no próximo evento (não fica travado 30 min após falha).
            lastWebhookReconfig.delete(instance);
            console.warn(`[Webhook WA] Falha ao reconfigurar webhook de ${instance}:`, webhookErr);
          }
        }
      }

      // Atualizar status para DISCONNECTED quando desconecta
      if (state === "close" || state === "connecting") {
        const { prisma } = await import("@/lib/prisma");
        await prisma.whatsappInstance.updateMany({
          where: { instanceName: instance },
          data: { status: state === "connecting" ? "CONNECTING" : "DISCONNECTED" },
        }).catch(() => {});
      }

      return NextResponse.json({ ok: true, event: "connection_update", state });
    }

    // ── MESSAGES_DELETE → mensagem apagada no WhatsApp ──────────────────────
    // Formatos possíveis do payload conforme a versão: uma key única
    // { id, remoteJid, fromMe }, um array de keys, ou { keys: [...] }.
    // Mantemos o conteúdo e marcamos deletedAt (aviso na UI).
    if (normalizedEvent === "messages.delete") {
      const { prisma } = await import("@/lib/prisma");
      const items: any[] = Array.isArray(data) ? data : Array.isArray(data?.keys) ? data.keys : (data ? [data] : []);
      const ids = items
        .map((k: any) => k?.id ?? k?.key?.id ?? k?.keyId)
        .filter((x: any): x is string => typeof x === "string" && x.length > 0);
      let updated = 0;
      if (ids.length > 0) {
        const r = await prisma.message.updateMany({
          where: { externalId: { in: ids }, deletedAt: null },
          data: { deletedAt: new Date() },
        });
        updated = r.count;
      }
      console.log(`[Webhook WA] messages.delete ids=${ids.join(",") || "?"} marcadas=${updated}`);
      pushSignal("messages.delete", ids.join(","), `marcadas=${updated}`);
      return NextResponse.json({ ok: true, event: "messages.delete", updated });
    }

    // ── MESSAGES_UPDATE → atualizar ACK (entregue / lido) ───────────────────
    if (normalizedEvent === "messages.update") {
      const { prisma } = await import("@/lib/prisma");
      const updates: any[] = Array.isArray(data) ? data : (data ? [data] : []);

      // Helpers — tentam múltiplos paths que diferentes versões da Evolution usam
      function extractMsgId(item: any): string | undefined {
        return item?.key?.id ?? item?.keyId ?? item?.id ?? item?.messageId;
      }
      function extractRawAck(item: any): unknown {
        return item?.update?.status ?? item?.status ?? item?.update?.ack ?? item?.ack;
      }

      // Debug: armazena payload bruto + extração para diagnóstico
      const debugItem = updates[0];
      recentAckPayloads.unshift({
        ts: new Date().toISOString(),
        instance,
        debug: {
          msgId: extractMsgId(debugItem),
          rawAck: extractRawAck(debugItem),
          fromMe: debugItem?.key?.fromMe ?? debugItem?.fromMe,
          count: updates.length,
          rawItem: debugItem, // payload bruto para encontrar novos formatos
        },
      });
      if (recentAckPayloads.length > 10) recentAckPayloads.pop();

      for (const item of updates) {
        const msgId = extractMsgId(item);
        const rawAck = extractRawAck(item);

        // Algumas versões sinalizam a EXCLUSÃO via messages.update:
        // update.messageStubType = 1/"REVOKE", status "DELETED", ou
        // update.message = null. Marca deletedAt (conteúdo mantido) e segue.
        const stub = item?.update?.messageStubType ?? item?.messageStubType;
        const isRevokeUpdate =
          stub === 1 || String(stub ?? "").toUpperCase() === "REVOKE" ||
          String(rawAck ?? "").toUpperCase() === "DELETED" ||
          (item?.update && "message" in item.update && item.update.message === null);
        if (msgId && isRevokeUpdate) {
          const r = await prisma.message.updateMany({
            where: { externalId: msgId, deletedAt: null },
            data: { deletedAt: new Date() },
          });
          console.log(`[Webhook WA] revoke via messages.update msg=${msgId} marcadas=${r.count}`);
          pushSignal("revoke.update", msgId, `marcadas=${r.count}`);
          continue;
        }

        if (!msgId || rawAck === undefined) {
          console.log(`[ACK] payload sem msgId/status — item=${JSON.stringify(item).slice(0, 300)}`);
          continue;
        }

        // Normaliza ACK para inteiro (Evolution pode enviar string ou número)
        const ACK_MAP: Record<string, number> = {
          ERROR: -1, PENDING: 0, SERVER_ACK: 1, DELIVERY_ACK: 2, READ: 3, PLAYED: 4,
          // variações lowercase / camel
          error: -1, pending: 0, sent: 1, server: 1, delivered: 2, read: 3, played: 4,
        };
        const ackInt: number | null =
          typeof rawAck === "number" ? rawAck :
          typeof rawAck === "string" ? (ACK_MAP[rawAck] ?? ACK_MAP[rawAck.toUpperCase()] ?? null) : null;

        // Recibo POR PARTICIPANTE (grupo): quando o update traz `participant`,
        // é o recibo de UMA pessoa — grava em receiptsByUser e NÃO mexe no ack
        // agregado (senão ✓✓ apareceria com só um participante recebendo).
        // Se a Evolution nunca enviar participant, este bloco fica inerte.
        const receiptJid: string | undefined =
          item?.participant ?? item?.key?.participant ?? item?.update?.participant ??
          item?.userJid ?? item?.update?.userJid;
        const receiptRemoteJid: string = String(item?.remoteJid ?? item?.key?.remoteJid ?? "");
        if (msgId && receiptJid && receiptRemoteJid.includes("@g.us") && ackInt !== null && ackInt >= 2) {
          const target = await prisma.message.findUnique({
            where: { externalId: msgId },
            select: { id: true, receiptsByUser: true },
          }).catch(() => null);
          if (target) {
            const cur: Record<string, any> = (target.receiptsByUser as any) ?? {};
            const prevAck = typeof cur[receiptJid]?.ack === "number" ? cur[receiptJid].ack : 0;
            if (ackInt > prevAck) {
              cur[receiptJid] = { ack: ackInt, at: new Date().toISOString() };
              await prisma.message.update({
                where: { id: target.id },
                data: { receiptsByUser: cur },
              }).catch(() => {});
            }
            pushSignal("receipt", msgId, `${receiptJid} ack=${ackInt}`);
          }
          continue;
        }

        if (ackInt !== null) {
          // ACK só sobe, nunca regride. Em grupos com 4 instâncias, eventos podem
          // chegar fora de ordem (ex: ack=3 chega antes de ack=2). Filtra por
          // `ack: { lt: novoAck } OR ack: null` para garantir progressão monotônica.
          const result = await prisma.message.updateMany({
            where: {
              externalId: msgId,
              OR: [{ ack: null }, { ack: { lt: ackInt } }],
            },
            data: { ack: ackInt },
          });
          console.log(`[ACK] msgId=${msgId} rawAck=${rawAck} ackInt=${ackInt} updated=${result.count}`);
        } else {
          console.log(`[ACK] não consegui mapear rawAck=${JSON.stringify(rawAck)} (msgId=${msgId})`);
        }
      }
      return NextResponse.json({ ok: true, event: "messages.update" });
    }

    // Processar apenas mensagens recebidas
    // A Evolution pode enviar como "messages.upsert" ou "MESSAGES_UPSERT" (webhookByEvents=true)
    if (normalizedEvent !== "messages.upsert") {
      return NextResponse.json({ ok: true, skipped: true });
    }

    // Auto-heal da config de webhook: garante que a lista de EVENTS acompanha o
    // deploy (ex: MESSAGES_DELETE novo) sem depender de reconexão nem do botão
    // "reconfigurar webhooks". O Map zera a cada deploy → o 1º evento de cada
    // instância pós-deploy reaplica a config; depois, throttle de 30min.
    // Fire-and-forget: nunca atrasa o processamento da mensagem.
    {
      const nowR = Date.now();
      const lastR = lastWebhookReconfig.get(instance) ?? 0;
      if (nowR - lastR >= WEBHOOK_RECONFIG_INTERVAL_MS) {
        lastWebhookReconfig.set(instance, nowR);
        void (async () => {
          try {
            const { prisma } = await import("@/lib/prisma");
            const { evolutionSetWebhookEvents } = await import("@/lib/evolution");
            const { buildWhatsappWebhookUrl } = await import("@/lib/webhook-auth");
            const baseUrl = process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") ?? "";
            if (!baseUrl) return;
            const inst = await prisma.whatsappInstance.findFirst({
              where: { instanceName: instance },
              select: { instanceToken: true },
            });
            await evolutionSetWebhookEvents(instance, buildWhatsappWebhookUrl(baseUrl), inst?.instanceToken ?? null);
            console.log(`[Webhook WA] webhook auto-reconfigurado (upsert) para ${instance}`);
            pushSignal("webhook.reconfig", undefined, instance);
          } catch (e: any) {
            // Mantém o throttle mesmo na falha — evita martelar a Evolution.
            console.warn(`[Webhook WA] auto-reconfig falhou para ${instance}:`, e?.message ?? e);
          }
        })();
      }
    }

    const message = data?.message;
    const key = data?.key;
    const fromMe = key?.fromMe === true;

    // ── Mensagem APAGADA (revoke) ───────────────────────────────────────────
    // O WhatsApp envia um protocolMessage (type REVOKE / 0) com a key da
    // mensagem original. MANTEMOS o conteúdo no LeadHub (valor pro atendimento)
    // e marcamos deletedAt — a UI mostra o aviso "apagada pelo remetente".
    {
      const proto = message?.protocolMessage;
      const pType = proto?.type;
      const isRevoke = pType === 0 || String(pType ?? "").toUpperCase() === "REVOKE";
      if (proto?.key?.id && isRevoke) {
        const { prisma } = await import("@/lib/prisma");
        const r = await prisma.message.updateMany({
          where: { externalId: proto.key.id, deletedAt: null },
          data: { deletedAt: new Date() },
        });
        console.log(`[Webhook WA] revoke msg=${proto.key.id} marcadas=${r.count}`);
        pushSignal("revoke.upsert", proto.key.id, `marcadas=${r.count}`);
        return NextResponse.json({ ok: true, event: "revoke", updated: r.count });
      }
    }

    // ── Reação (emoji) em mensagem ──────────────────────────────────────────
    // reactionMessage aponta pra key da mensagem alvo; text é o emoji ("" =
    // reação removida). Guardamos por reator (participant em grupo; remoteJid
    // em 1:1; "me:<instância>" quando fomos nós) pra render na UI.
    {
      const reaction = message?.reactionMessage;
      if (reaction?.key?.id) {
        const { prisma } = await import("@/lib/prisma");
        const emoji: string = typeof reaction.text === "string" ? reaction.text : "";
        const reactorKey: string = fromMe
          ? `me:${instance ?? "?"}`
          : (key?.participant ?? key?.remoteJid ?? "unknown");
        const target = await prisma.message.findUnique({
          where: { externalId: reaction.key.id },
          select: { id: true, reactions: true },
        }).catch(() => null);
        if (target) {
          const current: Record<string, any> = (target.reactions as any) ?? {};
          if (emoji) {
            current[reactorKey] = {
              emoji,
              name: fromMe ? null : (data?.pushName ?? null),
              fromMe,
              at: new Date().toISOString(),
            };
          } else {
            delete current[reactorKey];
          }
          await prisma.message.update({
            where: { id: target.id },
            data: { reactions: current },
          }).catch(() => {});
          console.log(`[Webhook WA] reação ${emoji || "(removida)"} em ${reaction.key.id} por ${reactorKey}`);
        }
        pushSignal("reaction", reaction.key.id, `${emoji || "(removida)"} por ${reactorKey} target=${target ? "ok" : "não-achado"}`);
        return NextResponse.json({ ok: true, event: "reaction" });
      }
    }

    // Timestamp real da mensagem (segundos → ms); fallback: agora
    const receivedAt = data?.messageTimestamp
      ? new Date(Number(data.messageTimestamp) * 1000)
      : new Date();

    // Citação: verifica contextInfo dentro das mensagens que suportam isso
    const contextInfo =
      message?.extendedTextMessage?.contextInfo ??
      message?.imageMessage?.contextInfo ??
      message?.videoMessage?.contextInfo ??
      message?.documentMessage?.contextInfo ??
      message?.audioMessage?.contextInfo ??
      message?.stickerMessage?.contextInfo ??
      null;
    const quotedId: string | null = contextInfo?.stanzaId ?? null;
    const quotedBody: string | null = contextInfo?.quotedMessage
      ? (contextInfo.quotedMessage.conversation ??
         contextInfo.quotedMessage.extendedTextMessage?.text ??
         contextInfo.quotedMessage.imageMessage?.caption ??
         contextInfo.quotedMessage.videoMessage?.caption ??
         "📎 Mídia")
      : null;

    // Extrair telefone do contato (sempre o remoteJid)
    const rawPhone = key?.remoteJid ?? "";
    const isGroup = rawPhone.includes("@g.us");
    // @lid = Linked Identity do WhatsApp Business (identificador anônimo, não é telefone real)
    const isLid = rawPhone.includes("@lid");

    // Para grupos e @lid: manter o JID completo como identificador; para individuais: só dígitos
    const phone = isGroup || isLid
      ? rawPhone                                              // "120363...@g.us" ou "276690...@lid"
      : rawPhone.replace("@s.whatsapp.net", "").replace(/\D/g, "");

    // Quem enviou dentro do grupo (participante)
    const participantPhone: string | null = isGroup
      ? (data?.participant ?? key?.participant ?? null)
      : null;

    // Nome do contato no WhatsApp (pushName vem da Evolution API)
    // Para mensagens individuais: nome do contato que enviou
    // Para mensagens de grupo: nome do participante que enviou a mensagem
    const contactName: string | null = data?.pushName ?? data?.verifiedBizName ?? null;
    const participantName: string | null = isGroup ? (data?.pushName ?? null) : null;

    if (!phone) {
      return NextResponse.json({ ok: true, skipped: "no_phone" });
    }

    // Detectar tipo de mídia quando não há texto puro
    function resolveBodyText(msg: any): string {
      // Texto puro
      if (msg?.conversation) return msg.conversation;
      if (msg?.extendedTextMessage?.text) return msg.extendedTextMessage.text;

      // Mídia com legenda
      if (msg?.imageMessage?.caption) return msg.imageMessage.caption;
      if (msg?.videoMessage?.caption) return msg.videoMessage.caption;
      if (msg?.documentMessage?.caption) return msg.documentMessage.caption;

      // Mídia sem legenda — descritores amigáveis
      if (msg?.audioMessage) return "🎵 Áudio";
      if (msg?.pttMessage) return "🎤 Áudio";
      if (msg?.imageMessage) return "🖼️ Imagem";
      if (msg?.videoMessage) return "🎥 Vídeo";
      if (msg?.documentMessage) {
        const name = msg.documentMessage.fileName ?? "Arquivo";
        return `📎 ${name}`;
      }
      if (msg?.stickerMessage) return "😄 Figurinha";
      if (msg?.locationMessage) {
        const { degreesLatitude: lat, degreesLongitude: lng } = msg.locationMessage;
        return lat != null ? `📍 Localização (${lat.toFixed(4)}, ${lng.toFixed(4)})` : "📍 Localização";
      }
      if (msg?.contactMessage) {
        const name = msg.contactMessage.displayName ?? "Contato";
        return `👤 Contato: ${name}`;
      }
      if (msg?.reactionMessage) return ""; // ignorar reações silenciosamente

      return "";
    }

    const body_text = resolveBodyText(message);

    if (!body_text) {
      return NextResponse.json({ ok: true, skipped: "no_text" });
    }

    // Extrair base64 apenas para imagem e áudio (vídeo/doc ignorados por tamanho)
    const messageType: string | undefined = data?.messageType;
    const isImageMsg = messageType === "imageMessage" || !!message?.imageMessage;
    const isAudioMsg = messageType === "audioMessage" || messageType === "pttMessage" || !!message?.audioMessage || !!message?.pttMessage;

    // Normaliza um candidato a base64: aceita string; converte Buffer serializado
    // em JSON ({ type: "Buffer", data: [...] } — é assim que o jpegThumbnail
    // chega quando o webhook está com base64:false). Qualquer outro formato →
    // null. Sem isso, um OBJETO ia parar em Message.mediaBase64 (coluna string),
    // o Prisma rejeitava e a MENSAGEM INTEIRA se perdia — imagens recebidas do
    // WhatsApp simplesmente não apareciam no LeadHub.
    const coerceBase64 = (v: any): string | null => {
      if (!v) return null;
      if (typeof v === "string") return v;
      if (typeof v === "object" && Array.isArray(v.data)) {
        try { return Buffer.from(v.data).toString("base64"); } catch { return null; }
      }
      return null;
    };

    // Evolution API pode colocar o base64 em locais diferentes dependendo da versão.
    // jpegThumbnail é sempre presente em imageMessage (preview de baixa resolução).
    const rawBase64: string | null =
      coerceBase64(data?.base64) ??
      coerceBase64(data?.message?.base64) ??
      coerceBase64(message?.imageMessage?.base64) ??
      coerceBase64(message?.imageMessage?.jpegThumbnail) ??   // preview sempre disponível
      coerceBase64(message?.audioMessage?.base64) ??
      coerceBase64(message?.pttMessage?.base64) ??
      null;

    // Só salvar base64 para imagem e áudio (ignorar vídeo e documento).
    // Com o webhook em base64:false, rawBase64 normalmente vem null → mediaBase64
    // fica null e a mídia é buscada sob demanda pelo endpoint /media.
    const mediaBase64: string | null = (rawBase64 && (isImageMsg || isAudioMsg)) ? rawBase64 : null;
    // mediaType é setado para TODA imagem/áudio (independente do base64): é o que
    // sinaliza `hasMedia` na UI e o mime pro fetch sob demanda. Sem ele, mídia
    // recebida com base64:false apareceria só como texto "[imagem]".
    // Preview de link (YouTube, Instagram, qualquer site): o WhatsApp de quem
    // mandou já manda título/descrição/miniatura prontos. Serve tanto pra
    // mensagem recebida quanto pro eco do celular da equipe.
    const { preview: linkPreview, thumb: linkThumb } = extractLinkPreview(message);

    // Documento (PDF, planilha, zip...). Baileys às vezes embrulha num
    // documentWithCaptionMessage quando veio com legenda.
    const docMsg =
      message?.documentMessage ??
      message?.documentWithCaptionMessage?.message?.documentMessage ??
      null;
    const isDocMsg = !!docMsg;
    const fileName: string | null = isDocMsg ? (docMsg.fileName ?? "arquivo") : null;
    // fileLength vem como string ou Long serializado dependendo da versão.
    const fileSize: number | null = (() => {
      if (!isDocMsg) return null;
      const n = Number(docMsg.fileLength?.low ?? docMsg.fileLength ?? 0);
      return Number.isFinite(n) && n > 0 ? n : null;
    })();

    const mediaType: string | null = (isImageMsg || isAudioMsg)
      ? (message?.imageMessage?.mimetype ??
         message?.audioMessage?.mimetype ??
         message?.pttMessage?.mimetype ??
         (isImageMsg ? "image/jpeg" : "audio/ogg; codecs=opus"))
      // Documento entra só com o MIME: é ele que liga o `hasMedia` da UI e o
      // download sob demanda. O base64 continua FORA do banco (nada de PDF de
      // 8MB no Postgres) — nunca somar isDocMsg ao gate do mediaBase64 acima.
      : isDocMsg
      ? (docMsg.mimetype ?? "application/octet-stream")
      : null;

    console.log(`[Webhook WA] mediaBase64=${mediaBase64 ? `present(${mediaBase64.length} chars)` : "null(on-demand)"} mediaType=${mediaType} messageType=${messageType}`);

    // Assistente pessoal: grupo solo do usuário vinculado por pareamento. Tem
    // que vir ANTES do desvio fromMe — num grupo só com o dono, toda mensagem
    // (inclusive a resposta do bot) chega como fromMe e nunca passaria pelo
    // processInboundMessage. Mensagens desse grupo não entram no inbox.
    if (isGroup) {
      try {
        const { handlePersonalAssistantWebhook } = await import("@/lib/personal-assistant/whatsapp");
        const handled = await handlePersonalAssistantWebhook({
          instanceName: instance,
          groupJid: rawPhone,
          messageId: key?.id ?? null,
          text: body_text,
          isAudio: isAudioMsg,
          fromMe,
          rawData: data,
        });
        if (handled) return NextResponse.json({ ok: true, saved: "personal-assistant" });
      } catch (e) {
        console.error("[Webhook WA] assistente pessoal falhou:", e);
      }

      // "Grupos OFF" na instância: com grupo de assistente vinculado a Evolution
      // continua entregando grupos (senão o assistente pararia); quem descarta
      // os demais é este filtro — nada de grupo entra na inbox.
      try {
        const { prisma } = await import("@/lib/prisma");
        const inst = await prisma.whatsappInstance.findFirst({ where: { instanceName: instance }, select: { acceptGroups: true } });
        if (inst && !inst.acceptGroups) return NextResponse.json({ ok: true, skipped: "groups_off" });
      } catch (e) {
        console.error("[Webhook WA] checagem de grupos falhou:", e);
      }
    }

    // Mensagem enviada pelo celular da instância (fromMe=true) → salvar como OUTBOUND
    if (fromMe) {
      const { prisma } = await import("@/lib/prisma");
      const waInstance = await prisma.whatsappInstance.findFirst({
        where: { instanceName: instance },
      });
      if (waInstance && key?.id) {
        // 1. Verificar se o registro já existe pelo externalId real.
        let ownExternalId: string = key.id;
        let existing = await prisma.message.findUnique({ where: { externalId: key.id } });
        // O registro com esse ID é de OUTRA empresa (instâncias de tenants
        // diferentes conversando entre si — ex.: agência testando o número do
        // cliente). NÃO é eco de grupo: não pode "corrigir" a cópia do outro
        // tenant. Esta empresa usa o ID escopado pra sua própria cópia.
        if (existing && existing.companyId !== waInstance.companyId) {
          ownExternalId = scopedExternalId(key.id, waInstance.companyId);
          existing = await prisma.message.findUnique({ where: { externalId: ownExternalId } });
        }

        // Correção de registro existente: em grupos com várias instâncias
        // nossas, quando enviamos pelo celular de UMA instância, as OUTRAS
        // ouvem o "eco" e disparam webhook com fromMe=false. Esse eco pode
        // gravar a mensagem ANTES deste webhook autoritativo (fromMe=true)
        // com:
        //   - direction errada (INBOUND, como se fosse o cliente), e/ou
        //   - instanceId errado (a instância que ouviu, não a que enviou)
        // Este webhook (fromMe=true) é a fonte da verdade: a instância que
        // recebe ele (waInstance) é a que REALMENTE enviou. Corrige os dois.
        if (existing && (existing.direction !== "OUTBOUND" || existing.instanceId !== waInstance.id)) {
          await prisma.message.update({
            where: { id: existing.id },
            data:  { direction: "OUTBOUND", instanceId: waInstance.id },
          }).catch(() => { /* não crítico */ });
          console.log(`[WA fromMe] corrigiu msg=${existing.id} ext=${key.id} dir=${existing.direction}→OUTBOUND inst=${existing.instanceId}→${waInstance.id}`);
          return NextResponse.json({ ok: true, saved: "outbound-corrected" });
        }

        if (!existing) {
          // Resolver alias @lid → número real (ocorre quando Evolution devolve remoteJid=@lid
          // mesmo que a mensagem foi enviada pelo app para o número real após um merge)
          let phoneForLookup = phone;
          if (phone.includes("@lid")) {
            const alias = await prisma.setting.findUnique({
              where: { key: `phone_alias:${waInstance.companyId}:${phone}` },
            });
            if (alias?.value) {
              phoneForLookup = alias.value;
              console.log(`[WA fromMe] @lid alias ${phone} → ${phoneForLookup}`);
            }
          }

          // 2. Tentar encontrar um registro salvo com ID-fallback "out-*" para o mesmo phone+body
          //    (criado pelo send/route.ts quando Evolution não retornou o ID no momento do envio)
          const thirtySecsAgo = new Date(Date.now() - 30_000);
          const fallback = await prisma.message.findFirst({
            where: {
              companyId: waInstance.companyId,
              phone: phoneForLookup,
              body: body_text,
              direction: "OUTBOUND",
              externalId: { startsWith: "out-" },
              receivedAt: { gte: thirtySecsAgo },
            },
            orderBy: { receivedAt: "desc" },
          });

          if (fallback) {
            // Atualiza o ID fallback → ID real para que o ACK funcione corretamente
            await prisma.message.update({
              where: { id: fallback.id },
              data: { externalId: ownExternalId },
            });
            console.log(`[WA fromMe] fallback externalId ${fallback.externalId} → ${key.id}`);
          } else {
            // Mensagem enviada pelo celular (não passou pela API) → upsert da Conversation antes
            const conv = await upsertConversation({
              companyId: waInstance.companyId,
              phone: phoneForLookup,
              direction: "OUTBOUND",
              body: body_text,
              instanceId: waInstance.id,
              receivedAt,
            });

            // Para @lid com alias resolvido: usa phoneForLookup (número real) para salvar sob a conversa correta.
            // mediaType/mediaBase64 entram AQUI também: sem eles, áudio e foto
            // mandados do celular da equipe viravam só o texto "🎵 Áudio" /
            // "🖼️ Imagem" — sem player, sem abrir a imagem e sem nada pra
            // transcrever. A mídia em si é buscada sob demanda pelo /media.
            const ownRow = await prisma.message.create({
              data: {
                externalId: ownExternalId,
                phone: phoneForLookup,
                participantPhone: isGroup ? (data?.participant ?? key?.participant ?? undefined) : undefined,
                participantName: isGroup ? (data?.pushName ?? undefined) : undefined,
                body: body_text,
                direction: "OUTBOUND",
                processed: true,
                rawPayload: body,
                receivedAt,
                companyId: waInstance.companyId,
                instanceId: waInstance.id,
                conversationId: conv.id,
                ...(mediaType ? { mediaType } : {}),
                ...(mediaBase64 ? { mediaBase64 } : {}),
                ...(fileName ? { fileName } : {}),
                ...(fileSize ? { fileSize } : {}),
                ...(linkPreview ? { linkPreview: linkPreview as any } : {}),
                ...(linkThumb ? { linkThumb } : {}),
                ...(quotedId ? { quotedId, quotedBody } : {}),
              },
            });

            // Áudio que saiu do celular da equipe → transcreve igual ao recebido.
            if (mediaType?.startsWith("audio/")) {
              void import("@/lib/transcribe").then(({ maybeAutoTranscribe }) =>
                maybeAutoTranscribe(ownRow.id, waInstance.companyId),
              ).catch(() => {});
            }

            // Mensagem digitada no CELULAR (não passou pela API — envios do
            // painel e do bot caem no `existing`/`fallback` acima) → humano
            // assumiu: agente autônomo desta conversa cala.
            if (!isGroup) {
              void import("@/lib/auto-agent").then(({ pauseBot }) => pauseBot(conv.id)).catch(() => {});
            }
          }
        }
        // Se existing !== null → já foi salvo corretamente pelo send/route.ts → não tocar
      }
      return NextResponse.json({ ok: true, saved: "outbound" });
    }

    const result = await processInboundMessage({
      instanceName: instance,
      phone,
      body: body_text,
      externalId: key?.id,
      rawPayload: body,
      contactName,
      participantPhone,
      participantName,
      receivedAt,
      quotedId,
      quotedBody,
      mediaBase64,
      mediaType,
      fileName,
      fileSize,
      linkPreview,
      linkThumb,
      fromMe,
    });

    return NextResponse.json({
      ok: true,
      leadId: result?.lead?.id,
      identifiedAs: result?.identifiedAs,
    });
  } catch (error) {
    console.error("[Webhook WA] Erro:", error);
    return NextResponse.json({ ok: false, error: "Erro interno" }, { status: 500 });
  }
}

// A Evolution API pode fazer um GET para verificar o webhook
// Também retorna os últimos payloads recebidos para diagnóstico
export async function GET() {
  const { AUTO_AGENT_REV, getRecentAutoAgentRuns } = await import("@/lib/auto-agent");
  // A rev do agente do Instagram sai aqui também: é o único ponto público que
  // dá pra conferir, depois de um deploy, qual versão está realmente no ar.
  const { IG_AUTO_AGENT_REV, getRecentIgAutoAgentRuns } = await import("@/lib/ig-auto-agent");
  return NextResponse.json({
    ok: true,
    service: "GoHub Webhook",
    autoAgentRev: AUTO_AGENT_REV,
    igAutoAgentRev: IG_AUTO_AGENT_REV,
    recentIgAutoAgentRuns: getRecentIgAutoAgentRuns(),
    recentAutoAgentRuns: getRecentAutoAgentRuns(),
    recentPayloads,
    recentAckPayloads,
    recentSignals,
  });
}
