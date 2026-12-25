/**
 * instagram.ts — núcleo do módulo de automação do Instagram (estilo ManyChat).
 *
 * Responsabilidades:
 *  - Resolver a conta IG (e a empresa dona) a partir do webhook.
 *  - (Fase 2) Casar comentários com IgAutomation por palavra-chave + post.
 *  - (Fase 2) Responder o comentário publicamente e mandar DM (private reply).
 *  - (Fase 3) Follow-gate: checar is_user_follow_business antes de liberar o link.
 *
 * FASE 1 (atual): recebe o webhook, valida tenant e LOGA o evento. As ações
 * (responder/DM) ficam como ganchos explícitos para a Fase 2 — sem efeitos
 * colaterais ainda, pra podermos conectar a conta e confirmar que os eventos
 * chegam antes de mexer na conta do cliente.
 */

import { prisma } from "@/lib/prisma";
import { instagramConfig, tokenCrypto } from "@/lib/instagram-oauth";
import { recordIgWebhookEvent } from "@/lib/instagram-debug";

// ─── Tipos do payload do webhook ──────────────────────────────────────────────

export interface IgCommentValue {
  id: string; // id do comentário
  from?: { id: string; username?: string };
  media?: { id: string; media_product_type?: string };
  text?: string;
  parent_id?: string; // se for resposta a outro comentário
}

export interface IgChange {
  field: string; // "comments" | "mentions" | ...
  value: IgCommentValue & Record<string, any>;
}

export interface IgMessagingEvent {
  sender?: { id: string };
  recipient?: { id: string };
  timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; quick_reply?: { payload?: string }; attachments?: unknown[] };
  postback?: { mid?: string; title?: string; payload?: string };
  reaction?: { mid?: string; action?: string };
}

export interface IgWebhookEntry {
  id: string; // id da conta IG (igUserId) — chave do tenant
  time?: number;
  changes?: IgChange[];
  messaging?: IgMessagingEvent[];
}

export interface IgWebhookBody {
  object?: string; // "instagram"
  entry?: IgWebhookEntry[];
}

// ─── Resolução de tenant ──────────────────────────────────────────────────────

/**
 * Acha a conta IG conectada (+ empresa) pelo id que vem no webhook (entry.id).
 * O Instagram pode mandar tanto o `user_id` quanto o `id` app-scoped, então
 * casamos contra os dois campos.
 */
export async function findAccountByWebhookId(entryId: string) {
  const select = {
    id: true,
    companyId: true,
    igUserId: true,
    username: true,
    status: true,
    accessTokenEnc: true,
  };
  // Prioriza o id primário (igUserId) — é o que o webhook usa de fato. O
  // igScopedId é só fallback (e pode coincidir com o igUserId de OUTRA conta,
  // então nunca deve ganhar de um match exato por igUserId).
  const byUserId = await prisma.instagramAccount.findFirst({ where: { igUserId: entryId }, select });
  if (byUserId) return byUserId;
  return prisma.instagramAccount.findFirst({ where: { igScopedId: entryId }, select });
}

/** Token em claro da conta (decifrado). Use só no servidor, nunca logar. */
export function decryptAccountToken(accessTokenEnc: string | null | undefined): string {
  return tokenCrypto.decrypt(accessTokenEnc);
}

// ─── Inbox: persistência de mensagens (DMs) ───────────────────────────────────

type IgMsgDir = "IN" | "OUT";
type IgMsgSrc = "ORGANIC" | "AUTOMATION" | "AGENT" | "EXTERNAL" | "AI";
type InboxChan = "INSTAGRAM" | "MESSENGER" | "FACEBOOK";

/**
 * Registra uma mensagem na inbox (cria/atualiza IgConversation + IgMessage).
 * Multi-canal: connectionId = InstagramAccount.id (IG) ou FacebookPage.pageId (FB).
 */
export async function recordIgMessage(opts: {
  companyId: string;
  channel?: InboxChan;
  connectionId: string;
  accountId?: string | null; // FK opcional, só pro canal INSTAGRAM
  participantId: string;
  username?: string | null;
  direction: IgMsgDir;
  source: IgMsgSrc;
  text?: string | null;
  mid?: string | null;
}): Promise<string | null> {
  // Idempotência por mid: o mesmo envio chega por dois caminhos (registro
  // direto no reply/automação + echo do webhook) e a Meta reentrega webhooks.
  // O primeiro grava; os demais são ignorados. Retorna o id da conversa.
  if (opts.mid) {
    const dupe = await prisma.igMessage.findFirst({
      where: { companyId: opts.companyId, mid: opts.mid },
      select: { conversationId: true },
    });
    if (dupe) return dupe.conversationId;
  }

  const now = new Date();
  const channel = opts.channel ?? "INSTAGRAM";
  // needsReply: vira true só quando o contato manda algo ORGÂNICO; qualquer
  // saída (automação/agente) zera.
  const needsReply = opts.direction === "IN" ? opts.source === "ORGANIC" : false;
  const convo = await prisma.igConversation.upsert({
    where: { connectionId_participantId: { connectionId: opts.connectionId, participantId: opts.participantId } },
    create: {
      companyId: opts.companyId,
      channel,
      connectionId: opts.connectionId,
      accountId: opts.accountId ?? null,
      participantId: opts.participantId,
      participantUsername: opts.username ?? null,
      lastMessageAt: now,
      lastMessageText: opts.text ?? null,
      lastDirection: opts.direction,
      needsReply,
      hadAutomation: opts.source === "AUTOMATION",
    },
    update: {
      participantUsername: opts.username ?? undefined,
      lastMessageAt: now,
      lastMessageText: opts.text ?? null,
      lastDirection: opts.direction,
      needsReply,
      ...(opts.source === "AUTOMATION" ? { hadAutomation: true } : {}),
    },
  });
  await prisma.igMessage.create({
    data: {
      conversationId: convo.id,
      companyId: opts.companyId,
      direction: opts.direction,
      source: opts.source,
      text: opts.text ?? null,
      mid: opts.mid ?? null,
    },
  });
  return convo.id;
}

// ─── Ações na Graph API ───────────────────────────────────────────────────────

const GRAPH = instagramConfig.graphBase;

/** Responde publicamente a um comentário. POST /{comment-id}/replies */
export async function replyToComment(commentId: string, message: string, token: string): Promise<void> {
  const params = new URLSearchParams({ message, access_token: token });
  const r = await fetch(`${GRAPH}/${commentId}/replies?${params.toString()}`, { method: "POST" });
  if (!r.ok) throw new Error(`reply ao comentário falhou: ${r.status} ${await r.text()}`);
}

/**
 * Manda DM (private reply) ao autor de um comentário. Janela de 7 dias, 1x por
 * comentário. POST /me/messages com recipient.comment_id.
 */
export async function sendPrivateReply(commentId: string, text: string, token: string): Promise<string | null> {
  return postDm({ recipient: { comment_id: commentId }, message: { text } }, token, "private reply (DM)");
}

/** POST /me/messages. Retorna o mid da mensagem enviada (idempotência com o echo do webhook). */
async function postDm(payload: unknown, token: string, errLabel: string): Promise<string | null> {
  const r = await fetch(`${GRAPH}/me/messages?access_token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error(`${errLabel} falhou: ${r.status} ${await r.text()}`);
  const j: any = await r.json().catch(() => null);
  return j?.message_id ?? null;
}

/**
 * Checa se o usuário segue a conta (follow-gate). Só funciona quando o igsid
 * está em contexto de mensagem (ex: depois que a pessoa respondeu no DM).
 * Retorna true/false, ou null quando não dá pra determinar.
 */
export async function getUserFollowStatus(igsid: string, token: string): Promise<boolean | null> {
  const params = new URLSearchParams({ fields: "is_user_follow_business", access_token: token });
  const r = await fetch(`${GRAPH}/${igsid}?${params.toString()}`);
  if (!r.ok) return null;
  const j: any = await r.json().catch(() => null);
  return j && typeof j.is_user_follow_business === "boolean" ? j.is_user_follow_business : null;
}

/**
 * Texto de dentro de um card (template com botões, carrossel) — é como robôs de
 * atendimento mandam o menu ("Escolha uma das opções para prosseguir"). Fica em
 * attachments[].payload, não em message.text; sem isso a inbox mostrava "—" e o
 * agente não sabia que tinha recebido nada. Best-effort: junta title/subtitle/
 * text que aparecerem no payload.
 */
function attachmentText(attachments: unknown): string | null {
  if (!Array.isArray(attachments)) return null;
  const found: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || !v || typeof v !== "object") return;
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if ((k === "title" || k === "subtitle" || k === "text") && typeof val === "string" && val.trim()) {
        if (!found.includes(val.trim())) found.push(val.trim());
      } else if (typeof val === "object") walk(val, depth + 1);
    }
  };
  for (const a of attachments) walk((a as any)?.payload ?? a, 0);
  const text = found.join("\n").slice(0, 1000);
  return text || null;
}

/** Busca nome/username do participante de um DM (User Profile API). Best-effort. */
export async function getIgUserProfile(igsid: string, token: string): Promise<{ username: string | null; name: string | null }> {
  try {
    const params = new URLSearchParams({ fields: "name,username", access_token: token });
    const r = await fetch(`${GRAPH}/${igsid}?${params.toString()}`);
    if (!r.ok) return { username: null, name: null };
    const j: any = await r.json();
    return { username: j.username ?? null, name: j.name ?? null };
  } catch {
    return { username: null, name: null };
  }
}

/** Manda DM a um usuário pelo IGSID (janela de 24h). POST /me/messages recipient.id */
export async function sendMessageToUser(igsid: string, text: string, token: string): Promise<string | null> {
  return postDm({ recipient: { id: igsid }, message: { text } }, token, "DM (recipient.id)");
}

// ─── Mensagens com botões (quick replies) ────────────────────────────────────

export type IgButton = { title: string; payload: string };

function quickReplies(buttons: IgButton[]) {
  // Instagram limita o título a ~20 chars.
  return buttons.map((b) => ({ content_type: "text", title: b.title.slice(0, 20), payload: b.payload }));
}

/** Private reply (comment_id) com botões clicáveis. */
export async function sendPrivateReplyWithButtons(commentId: string, text: string, buttons: IgButton[], token: string): Promise<string | null> {
  return postDm(
    { recipient: { comment_id: commentId }, message: { text, quick_replies: quickReplies(buttons) } },
    token,
    "private reply c/ botão",
  );
}

/** DM a um usuário (recipient.id) com botões clicáveis. */
export async function sendMessageWithButtons(igsid: string, text: string, buttons: IgButton[], token: string): Promise<string | null> {
  return postDm({ recipient: { id: igsid }, message: { text, quick_replies: quickReplies(buttons) } }, token, "DM c/ botão");
}

// Payloads dos botões (postback/quick_reply). Formato: PREFIX:automationId
const CTA_PREFIX = "IG_CTA:";        // botão "quero receber" da DM de abertura
const FOLLOWED_PREFIX = "IG_FOLLOWED:"; // botão "já te segui"
const DEFAULT_CTA_LABEL = "Quero receber";
const DEFAULT_FOLLOWED_LABEL = "Já te segui ✅";
const DEFAULT_ASK_FOLLOW = 'Pra liberar o link, é só me seguir e responder "ok" aqui no direct que eu te mando 🚀';

/** Anexa o link do perfil à mensagem de "me segue" (facilita ir e voltar). */
function withProfileLink(text: string, username?: string | null): string {
  if (!username) return text;
  const url = `https://instagram.com/${username}`;
  return text.includes(url) ? text : `${text}\n👉 ${url}`;
}

function pickRandom(arr: string[]): string | undefined {
  if (!arr.length) return undefined;
  return arr[Math.floor(Math.random() * arr.length)];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Repete uma ação quando o erro é transitório. O webhook do Instagram chega
 * antes do comentário ficar consultável na API ("Object does not exist" /
 * subcode 33 / "unknown error"), então tentamos de novo com pequena espera.
 */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3, delayMs = 2500): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e: any) {
      lastErr = e;
      const msg = String(e?.message ?? "");
      const transient = /does not exist|cannot be loaded|missing permissions|unknown error|"code":\s*1\b|error_subcode":\s*33/i.test(msg);
      if (i < attempts - 1 && transient) {
        await sleep(delayMs);
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

// ─── Ponto de entrada do webhook ──────────────────────────────────────────────

/**
 * Processa o corpo do webhook. Itera as entries, resolve o tenant e despacha
 * para o handler de comentário ou mensagem.
 */
export async function processInstagramWebhook(body: IgWebhookBody): Promise<void> {
  if (body?.object !== "instagram" || !Array.isArray(body.entry)) {
    console.log(`[IG] ignorando payload object=${body?.object}`);
    return;
  }

  for (const entry of body.entry) {
    const account = await findAccountByWebhookId(entry.id);
    if (!account) {
      console.warn(`[IG] conta ${entry.id} não conectada a nenhuma empresa — ignorando`);
      recordIgWebhookEvent({ type: "no_account", accountIgUserId: entry.id, note: "conta não conectada" });
      continue;
    }
    if (account.status !== "ACTIVE") {
      console.warn(`[IG] conta ${entry.id} status=${account.status} — ignorando`);
      continue;
    }

    // Comentários (e menções) chegam em `changes`.
    for (const change of entry.changes ?? []) {
      if (change.field === "comments") {
        await handleCommentEvent(account, change.value);
      } else {
        console.log(`[IG] change field=${change.field} (empresa=${account.companyId}) — não tratado`);
      }
    }

    // DMs e postbacks chegam em `messaging`.
    for (const msg of entry.messaging ?? []) {
      await handleMessageEvent(account, msg);
    }
  }
}

type ResolvedAccount = NonNullable<Awaited<ReturnType<typeof findAccountByWebhookId>>>;

// ─── Handlers (Fase 1: log; Fase 2/3: ações) ──────────────────────────────────

async function handleCommentEvent(account: ResolvedAccount, value: IgCommentValue): Promise<void> {
  // Ignora comentários da própria conta (auto-resposta gera echo).
  if (value.from?.id && value.from.id === account.igUserId) return;

  console.log(
    `[IG] comentário empresa=${account.companyId} media=${value.media?.id} ` +
      `de=@${value.from?.username ?? value.from?.id} texto=${JSON.stringify(value.text)}`,
  );
  recordIgWebhookEvent({
    type: "comment",
    accountIgUserId: account.igUserId,
    companyId: account.companyId,
    from: value.from?.id ?? null,
    username: value.from?.username ?? null,
    text: value.text ?? null,
    mediaId: value.media?.id ?? null,
  });

  const commentId = value.id;
  const mediaId = value.media?.id ?? null;
  const commenterId = value.from?.id;
  if (!commentId || !commenterId) return;

  // 1. Automações ativas da conta que se aplicam a este post (mediaId igual ou
  //    null = qualquer post).
  const automations = await prisma.igAutomation.findMany({
    where: {
      accountId: account.id,
      enabled: true,
      OR: [{ mediaId }, { mediaId: null }],
    },
    orderBy: { createdAt: "asc" },
  });

  // 2. Filtra por gatilho (ANY = sempre; KEYWORD = texto contém alguma palavra).
  const text = (value.text ?? "").toLowerCase();
  const matched = automations.filter((a) => {
    if (a.triggerType === "ANY") return true;
    return a.keywords.some((k) => k && text.includes(k.toLowerCase()));
  });
  // Palavra-chave vence "qualquer comentário": sem isso, uma automação ANY mais
  // antiga engole o comentário "PÁGINA" e entrega o link errado. O sort é estável,
  // então entre automações do mesmo tipo continua valendo a mais antiga.
  matched.sort((a, b) => Number(a.triggerType === "ANY") - Number(b.triggerType === "ANY"));
  if (!matched.length) return;

  const token = decryptAccountToken(account.accessTokenEnc);
  if (!token) {
    console.error(`[IG] sem token pra conta ${account.id} — não dá pra agir`);
    return;
  }

  // Modo IA: o comentário só entra na fila — a IA classifica, escreve e o cron
  // publica em ritmo humano (src/lib/instagram-ai-replies.ts). Respostas dentro
  // de uma thread (parent_id) são gente conversando entre si: não entra.
  if (matched[0].replyMode === "AI") {
    if (value.parent_id) return;
    await enqueueAiReply({
      companyId: account.companyId,
      accountId: account.id,
      automationId: matched[0].id,
      commentId,
      mediaId,
      igCommenterId: commenterId,
      username: value.from?.username ?? null,
      commentText: value.text ?? null,
      source: "WEBHOOK",
    });
    return;
  }

  // Só a PRIMEIRA automação que casa age neste comentário. O Instagram permite
  // apenas 1 private reply por comentário — disparar várias geraria erro 500 na
  // 2ª. (Regra "primeiro match vence", estilo ManyChat.)
  for (const a of matched.slice(0, 1)) {
    // 3. Idempotência: 1 run por (automação, comentário).
    const existing = await prisma.igAutomationRun.findUnique({
      where: { automationId_commentId: { automationId: a.id, commentId } },
    });
    if (existing && existing.status !== "PENDING" && existing.status !== "FAILED") {
      continue; // já tratado
    }
    const run =
      existing ??
      (await prisma.igAutomationRun.create({
        data: {
          companyId: account.companyId,
          accountId: account.id,
          automationId: a.id,
          igCommenterId: commenterId,
          username: value.from?.username ?? null,
          mediaId,
          commentId,
          commentText: value.text ?? null,
          status: "PENDING",
        },
      }));

    try {
      // 4. Resposta pública ao comentário.
      if (a.replyToComment) {
        const reply = pickRandom(a.commentReplies);
        if (reply) {
          await withRetry(() => replyToComment(commentId, reply, token));
          await prisma.igAutomationRun.update({
            where: { id: run.id },
            data: { status: "COMMENT_REPLIED" },
          });
        }
      }

      // 5. DM (fluxo de botão ou simples, com follow-gate opcional).
      await runAutomationDm(account, a, run.id, commentId, commenterId, token);
      console.log(`[IG] automação ${a.id} processada p/ comentário ${commentId}`);
    } catch (e: any) {
      console.error(`[IG] falha na automação ${a.id}:`, e?.message);
      await prisma.igAutomationRun.update({
        where: { id: run.id },
        data: { status: "FAILED", errorDetail: e?.message?.slice(0, 500) ?? "erro" },
      });
    }
  }
}

/**
 * Manda a DM da automação ao autor do comentário e atualiza o run. Dois fluxos:
 *  (a) BOTÃO (dmButtonLabel preenchido): manda a abertura + botão CTA; a
 *      checagem de follow e a entrega acontecem no CLIQUE do botão
 *      (handleMessageEvent → resolveButtonClick).
 *  (b) SIMPLES: manda o conteúdo direto (follow-gate por texto "ok").
 * Lança em erro de envio — quem chama marca o run como FAILED.
 */
export async function runAutomationDm(
  account: { id: string; companyId: string; username: string | null },
  a: {
    id: string;
    sendDm: boolean;
    dmText: string | null;
    dmLinkUrl: string | null;
    dmButtonLabel: string | null;
    requireFollow: boolean;
    notFollowingText: string | null;
  },
  runId: string,
  commentId: string,
  commenterId: string,
  token: string,
): Promise<void> {
  const acc = account as ResolvedAccount;
  if (a.sendDm && a.dmButtonLabel) {
    const opening = a.dmText || "Toca no botão abaixo pra receber 👇";
    const mid = await withRetry(() =>
      sendPrivateReplyWithButtons(commentId, opening, [{ title: a.dmButtonLabel!, payload: CTA_PREFIX + a.id }], token),
    );
    await outAuto(acc, commenterId, opening, mid);
    await prisma.igAutomationRun.update({ where: { id: runId }, data: { status: "DM_SENT" } });
    return;
  }
  if (!a.sendDm) {
    await prisma.igAutomationRun.update({ where: { id: runId }, data: { status: "COMPLETED" } });
    return;
  }

  const fullDm = [a.dmText, a.dmLinkUrl].filter(Boolean).join("\n");
  if (a.requireFollow) {
    // Tenta saber se já segue (só funciona em contexto de DM; do comentário
    // costuma vir null → tratamos como "ainda não confirmado").
    const follows = await getUserFollowStatus(commenterId, token);
    if (follows === true && fullDm) {
      const mid = await withRetry(() => sendPrivateReply(commentId, fullDm, token));
      await outAuto(acc, commenterId, fullDm, mid);
      await prisma.igAutomationRun.update({
        where: { id: runId },
        data: { status: "COMPLETED", followState: "FOLLOWING" },
      });
    } else {
      // Pede pra seguir (com link do perfil); libera o link quando responder no DM.
      const ask = withProfileLink(a.notFollowingText || DEFAULT_ASK_FOLLOW, account.username);
      const mid = await withRetry(() => sendPrivateReply(commentId, ask, token));
      await outAuto(acc, commenterId, ask, mid);
      await prisma.igAutomationRun.update({
        where: { id: runId },
        data: {
          status: "AWAITING_FOLLOW",
          followState: follows === false ? "NOT_FOLLOWING" : "UNKNOWN",
        },
      });
    }
  } else if (fullDm) {
    const mid = await withRetry(() => sendPrivateReply(commentId, fullDm, token));
    await outAuto(acc, commenterId, fullDm, mid);
    await prisma.igAutomationRun.update({ where: { id: runId }, data: { status: "COMPLETED" } });
  } else {
    await prisma.igAutomationRun.update({ where: { id: runId }, data: { status: "COMPLETED" } });
  }
}

/** Oculta um comentário (spam/golpe). POST /{comment-id}?hide=true */
export async function hideComment(commentId: string, token: string): Promise<void> {
  const params = new URLSearchParams({ hide: "true", access_token: token });
  const r = await fetch(`${GRAPH}/${commentId}?${params.toString()}`, { method: "POST" });
  if (!r.ok) throw new Error(`ocultar comentário falhou: ${r.status} ${await r.text()}`);
}

/** Retry de erro transitório da Graph API (exportado pro worker da IA). */
export const igWithRetry = withRetry;

/**
 * Põe um comentário na fila da IA (modo AI). Idempotente por (conta, comentário):
 * reentrega do webhook ou "puxar antigos" de novo não duplica.
 */
export async function enqueueAiReply(d: {
  companyId: string;
  accountId: string;
  automationId: string;
  commentId: string;
  mediaId: string | null;
  igCommenterId: string | null;
  username: string | null;
  commentText: string | null;
  likeCount?: number;
  source: "WEBHOOK" | "BACKFILL";
}): Promise<boolean> {
  const exists = await prisma.igAiReply.findUnique({
    where: { accountId_commentId: { accountId: d.accountId, commentId: d.commentId } },
    select: { id: true },
  });
  if (exists) return false;
  try {
    await prisma.igAiReply.create({
      data: { ...d, likeCount: d.likeCount ?? 0, status: "QUEUED" },
    });
    return true;
  } catch {
    return false; // corrida com outra entrega do mesmo comentário (unique)
  }
}

/**
 * O echo é de algo que o PRÓPRIO sistema enviou (agente, automação, painel)?
 * Duas checagens, porque o mid nem sempre chega antes do echo:
 *  1. mid já gravado — o envio registrou a mensagem com o mesmo id;
 *  2. mesmo texto saindo pelo sistema nos últimos 2 minutos — cobre a corrida
 *     entre o registro do envio e a chegada do webhook.
 * Falso positivo aqui só adia o pause; falso negativo pausaria o agente por
 * causa da própria mensagem dele — por isso as duas redes.
 */
async function isSystemEcho(
  companyId: string,
  conversationId: string | null,
  mid: string | null,
  text: string | null,
): Promise<boolean> {
  try {
    if (mid) {
      const byMid = await prisma.igMessage.findFirst({
        where: { companyId, mid },
        select: { id: true },
      });
      if (byMid) return true;
    }
    const t = text?.trim();
    if (conversationId && t) {
      const recent = await prisma.igMessage.findFirst({
        where: {
          conversationId,
          direction: "OUT",
          source: { in: ["AI", "AUTOMATION", "AGENT"] },
          text: t,
          createdAt: { gte: new Date(Date.now() - 2 * 60_000) },
        },
        select: { id: true },
      });
      if (recent) return true;
    }
  } catch (e: any) {
    // Na dúvida, trata como eco do sistema: não pausar por engano é mais
    // seguro do que silenciar o agente sem motivo.
    console.error("[IG] isSystemEcho:", e?.message);
    return true;
  }
  return false;
}

async function handleMessageEvent(account: ResolvedAccount, msg: IgMessagingEvent): Promise<void> {
  // Echo = mensagem que NÓS enviamos (app do Instagram, Business Suite ou API).
  // Persiste como OUT pra thread da inbox ficar completa. O mid deduplica
  // contra o registro feito no envio (reply da inbox / automação); sem match,
  // a mensagem foi enviada fora do LeadHub → source EXTERNAL.
  if (msg.message?.is_echo) {
    const participantId = msg.recipient?.id;
    if (!participantId || participantId === account.igUserId) return;
    // Busca o @ do destinatário: sem ele a lista mostra o IGSID cru e o
    // casamento com o Lead (que é por @username) não acontece. Numa conversa
    // que começou por DM nossa (prospecção), o echo é a ÚNICA chance de gravar.
    const echoToken = decryptAccountToken(account.accessTokenEnc);
    let echoUsername: string | null = null;
    if (echoToken) {
      const prof = await getIgUserProfile(participantId, echoToken);
      echoUsername = prof.username ?? prof.name ?? null;
    }
    // O echo chega TANTO de mensagem nossa enviada por fora (app do Instagram,
    // Business Suite) QUANTO do que o próprio sistema acabou de mandar (agente,
    // automação, resposta do painel). Só o primeiro caso significa "humano
    // assumiu" — o segundo faria o agente se pausar sozinho a cada resposta.
    const prevConv = await prisma.igConversation.findFirst({
      where: { connectionId: account.id, participantId },
      select: { id: true, lastDirection: true },
    });
    // "Humano assumiu" só faz sentido quando havia um contato ESPERANDO
    // resposta (última mensagem era dele). Mensagem nossa sem nada pendente é
    // ABORDAGEM ou follow-up de prospecção — pausar ali calava o agente antes
    // da pessoa responder, e ele ignorava o "Sim" dias depois.
    const contactWasWaiting = prevConv?.lastDirection === "IN";
    const systemEcho = await isSystemEcho(
      account.companyId,
      prevConv?.id ?? null,
      msg.message?.mid ?? null,
      msg.message?.text ?? null,
    );

    const convoId = await recordIgMessage({
      companyId: account.companyId,
      channel: "INSTAGRAM",
      connectionId: account.id,
      accountId: account.id,
      participantId,
      username: echoUsername,
      direction: "OUT",
      source: "EXTERNAL",
      text: msg.message?.text ?? null,
      mid: msg.message?.mid ?? null,
    }).catch((e) => {
      console.error("[IG] persist echo:", e?.message);
      return null;
    });

    if (convoId) {
      const { cancelIgAutoAgent } = await import("./ig-auto-agent");
      // Cancela a resposta automática que estava no forno (o time chegou antes).
      cancelIgAutoAgent(convoId);
      // Mensagem escrita por uma PESSOA fora do LeadHub → o agente sai de cena
      // nessa conversa, igual ao WhatsApp. Sem isso ele voltava a responder na
      // próxima mensagem do contato, por cima de quem já estava atendendo.
      if (!systemEcho && contactWasWaiting) {
        const paused = await prisma.igConversation.updateMany({
          where: { id: convoId, aiMode: "ACTIVE" },
          data: { aiMode: "PAUSED_HUMAN", aiPausedBy: "HUMAN" } as any,
        }).catch(() => ({ count: 0 }));
        if (paused.count > 0) console.log(`[IG] humano assumiu pelo app — agente pausado na conv ${convoId}`);
      }
    }
    return;
  }
  const senderId = msg.sender?.id;
  if (!senderId || senderId === account.igUserId) return;

  const payload = msg.message?.quick_reply?.payload || msg.postback?.payload || "";
  console.log(`[IG] DM empresa=${account.companyId} de=${senderId} payload=${payload || "-"} texto=${JSON.stringify(msg.message?.text)}`);
  recordIgWebhookEvent({
    type: "message",
    accountIgUserId: account.igUserId,
    companyId: account.companyId,
    from: senderId,
    text: msg.message?.text ?? payload ?? null,
    note: payload ? "botão" : null,
  });

  const token = decryptAccountToken(account.accessTokenEnc);

  // Busca o @username do participante (pra inbox mostrar o @ em vez do ID).
  let username: string | null = null;
  if (token) {
    const prof = await getIgUserProfile(senderId, token);
    username = prof.username ?? prof.name ?? null;
  }

  // Persiste o DM recebido na inbox (com botão → automação; senão → orgânico).
  const convoId = await recordIgMessage({
    companyId: account.companyId,
    channel: "INSTAGRAM",
    connectionId: account.id,
    accountId: account.id,
    participantId: senderId,
    username,
    direction: "IN",
    source: payload ? "AUTOMATION" : "ORGANIC",
    text: msg.message?.text ?? attachmentText(msg.message?.attachments) ?? (payload ? `[botão] ${payload}` : null),
    mid: msg.message?.mid ?? null,
  }).catch((e) => {
    console.error("[IG] persist inbound:", e?.message);
    return null;
  });

  if (!token) return;

  try {
    // Clique no botão CTA da DM de abertura ("quero receber").
    if (payload.startsWith(CTA_PREFIX)) {
      await resolveButtonClick(account, senderId, payload.slice(CTA_PREFIX.length), token);
      return;
    }
    // Clique no botão "já te segui".
    if (payload.startsWith(FOLLOWED_PREFIX)) {
      const key = payload.slice(FOLLOWED_PREFIX.length);
      // Gate aberto pelo Direct (agente) — não tem automação por trás.
      if (key === DIRECT_GATE_KEY) {
        await resolveDirectFollowGate(account, senderId, token);
        return;
      }
      await resolveButtonClick(account, senderId, key, token);
      return;
    }
    // Prospect da rotina respondeu? Promove PROSPECCAO → LEADS pelo @ (best-
    // effort, independente do agente responder).
    if (username) {
      const { promoteIgProspectOnReply } = await import("./ig-auto-agent");
      promoteIgProspectOnReply(account.companyId, username, convoId).catch((e: any) =>
        console.error("[IG] promote prospect:", e?.message),
      );
    }
    // Texto comum: primeiro o gate aberto pelo Direct (agente), depois o gate
    // do fluxo SIMPLES das automações de post (responder "ok").
    const gateConsumed =
      (await resolveDirectFollowGate(account, senderId, token)) ||
      (await resolveTextFollowGate(account, senderId, token));
    // DM orgânica sem automação pendente → agente IA do Direct (se a conta
    // tiver agente vinculado; o motor refaz todos os guards antes de responder).
    if (!gateConsumed && convoId) {
      const { scheduleIgAutoAgent } = await import("./ig-auto-agent");
      scheduleIgAutoAgent(convoId);
    }
  } catch (e: any) {
    console.error(`[IG] handleMessageEvent erro:`, e?.message);
  }
}

function findOpenRun(accountId: string, igCommenterId: string, automationId: string) {
  return prisma.igAutomationRun.findFirst({
    where: { accountId, igCommenterId, automationId, status: { notIn: ["COMPLETED"] } },
    orderBy: { createdAt: "desc" },
    include: { automation: true },
  });
}

/** Conteúdo final entregue depois do gate (texto + link). */
function deliveredContent(a: { deliveredText: string | null; dmLinkUrl: string | null }): string {
  return [a.deliveredText, a.dmLinkUrl].filter(Boolean).join("\n") || "Aqui está! 🎉";
}

/** Registra na inbox uma DM de saída enviada pela automação. */
function outAuto(account: ResolvedAccount, participantId: string, text: string, mid?: string | null) {
  return recordIgMessage({
    companyId: account.companyId,
    channel: "INSTAGRAM",
    connectionId: account.id,
    accountId: account.id,
    participantId,
    direction: "OUT",
    source: "AUTOMATION",
    text,
    mid: mid ?? null,
  }).catch((e: any) => console.error("[IG] persist out:", e?.message));
}

// ─── Follow-gate iniciado pelo DIRECT (agente de IA) ─────────────────────────
// Mesma máquina do gate dos posts (checagem real de follow + botão "já te
// segui" + estado AWAITING_FOLLOW), só que o run nasce da conversa do Direct
// (automationId = null) e, ao confirmar o follow, quem entrega é o AGENTE —
// com o diagnóstico personalizado, não um texto fixo.
const DIRECT_GATE_KEY = "direct";

/**
 * Texto de "me segue" do gate do DIRECT.
 *
 * Primeiro o texto do próprio agente (Assistant.followAskText). Só se ele não
 * tiver é que cai no texto da automação de post — era de onde vinha antes, e
 * manter a herança evita mudar o comportamento de quem já configurou lá.
 */
async function askFollowText(account: ResolvedAccount): Promise<string> {
  const agent = await prisma.assistant.findFirst({
    where: { igAccountId: account.id, isActive: true, followAskText: { not: null } } as any,
    orderBy: { updatedAt: "desc" },
    select: { followAskText: true } as any,
  });
  const own = ((agent as any)?.followAskText as string | null)?.trim();
  if (own) return withProfileLink(own, account.username);

  const a = await prisma.igAutomation.findFirst({
    where: { accountId: account.id, enabled: true, requireFollow: true, notFollowingText: { not: null } },
    orderBy: { updatedAt: "desc" },
    select: { notFollowingText: true },
  });
  return withProfileLink(a?.notFollowingText || DEFAULT_ASK_FOLLOW, account.username);
}

/**
 * Chamado pelo agente do Direct quando ele vai entregar algo e precisa do
 * follow. Retorna:
 *  - "FOLLOWING": já segue, pode entregar na hora;
 *  - "ASKED": não segue — pedido enviado (com botão) e run AWAITING_FOLLOW criado;
 *  - "ERROR": não deu pra checar/enviar (o agente segue o fluxo normal).
 */
export async function startDirectFollowGate(
  account: ResolvedAccount,
  senderId: string,
  username: string | null,
  token: string,
): Promise<"FOLLOWING" | "ASKED" | "ERROR"> {
  try {
    const follows = await getUserFollowStatus(senderId, token);
    if (follows === true) return "FOLLOWING";

    // Já existe um pedido em aberto? Não repete (evita insistir no follow).
    const open = await prisma.igAutomationRun.findFirst({
      where: { accountId: account.id, igCommenterId: senderId, automationId: null, status: "AWAITING_FOLLOW" },
      select: { id: true },
    });
    if (open) return "ASKED";

    const ask = await askFollowText(account);
    const mid = await sendMessageWithButtons(
      senderId,
      ask,
      [{ title: DEFAULT_FOLLOWED_LABEL, payload: FOLLOWED_PREFIX + DIRECT_GATE_KEY }],
      token,
    );
    await outAuto(account, senderId, ask, mid);
    await prisma.igAutomationRun.create({
      data: {
        companyId: account.companyId,
        accountId: account.id,
        automationId: null,
        igCommenterId: senderId,
        username: username ?? null,
        status: "AWAITING_FOLLOW",
        followState: follows === false ? "NOT_FOLLOWING" : "UNKNOWN",
      },
    });
    console.log(`[IG] follow-gate do Direct aberto p/ ${senderId}`);
    return "ASKED";
  } catch (e: any) {
    console.error("[IG] startDirectFollowGate:", e?.message);
    return "ERROR";
  }
}

/**
 * Contato respondeu (texto ou botão) com um gate de Direct pendente: confere o
 * follow de verdade. Confirmado → fecha o run e chama o AGENTE pra entregar.
 * Retorna true quando havia gate pendente (a mensagem foi consumida aqui).
 */
async function resolveDirectFollowGate(account: ResolvedAccount, senderId: string, token: string): Promise<boolean> {
  const run = await prisma.igAutomationRun.findFirst({
    where: { accountId: account.id, igCommenterId: senderId, automationId: null, status: "AWAITING_FOLLOW" },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true, updatedAt: true },
  });
  if (!run) return false;

  const follows = await getUserFollowStatus(senderId, token);
  // A checagem tem TRÊS respostas: sim, não e "não consegui verificar" (null —
  // erro da API/permissão). Tratar null como "não segue" prendia a pessoa num
  // loop: ela clicava "já te segui" e recebia o mesmo pedido de novo. Além
  // disso, a Meta demora a refletir um follow recém-feito, então o "não" logo
  // após o clique é frequentemente falso.
  // Regra: benefício da dúvida — libera quando não dá pra confirmar, e não
  // cobra o follow mais de uma vez (a pessoa já afirmou que seguiu).
  const jaCobrouAntes = run.updatedAt.getTime() - run.createdAt.getTime() > 1_000;
  if (follows === true || follows === null || jaCobrouAntes) {
    await prisma.igAutomationRun.update({
      where: { id: run.id },
      // Grava o estado REAL (não assume FOLLOWING quando só demos o benefício
      // da dúvida) — o relatório continua honesto.
      data: { status: "COMPLETED", followState: follows === true ? "FOLLOWING" : "UNKNOWN" },
    });
    const conv = await prisma.igConversation.findFirst({
      where: { accountId: account.id, participantId: senderId },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    if (conv) {
      const { scheduleIgAutoAgent } = await import("./ig-auto-agent");
      scheduleIgAutoAgent(conv.id); // agora o agente entrega o diagnóstico
    }
    console.log(`[IG] follow-gate do Direct liberado p/ ${senderId} (run ${run.id})`);
  } else {
    const ask = await askFollowText(account);
    const mid = await sendMessageToUser(senderId, ask, token);
    await outAuto(account, senderId, ask, mid);
    await prisma.igAutomationRun.update({
      where: { id: run.id },
      data: { followState: follows === false ? "NOT_FOLLOWING" : "UNKNOWN" },
    });
  }
  return true;
}

/** Resolve clique de botão (CTA "quero receber" ou "já te segui"): checa follow e entrega. */
async function resolveButtonClick(account: ResolvedAccount, senderId: string, automationId: string, token: string) {
  const run = await findOpenRun(account.id, senderId, automationId);
  if (!run || !run.automation) return;
  const a = run.automation;

  // Sem follow-gate → entrega direto.
  if (!a.requireFollow) {
    const mid = await sendMessageToUser(senderId, deliveredContent(a), token);
    await outAuto(account, senderId, deliveredContent(a), mid);
    await prisma.igAutomationRun.update({ where: { id: run.id }, data: { status: "COMPLETED", followState: "FOLLOWING" } });
    return;
  }

  const follows = await getUserFollowStatus(senderId, token);
  // null = a API nao respondeu se segue (erro/permissao). Travar a entrega
  // nesse caso pune quem seguiu de verdade por uma falha nossa — libera.
  if (follows === true || follows === null) {
    const mid = await sendMessageToUser(senderId, deliveredContent(a), token);
    await outAuto(account, senderId, deliveredContent(a), mid);
    await prisma.igAutomationRun.update({ where: { id: run.id }, data: { status: "COMPLETED", followState: "FOLLOWING" } });
    console.log(`[IG] follow-gate (botão) liberado p/ ${senderId} (run ${run.id})`);
  } else {
    // Pede pra seguir com link do perfil + botão "já te segui".
    const ask = withProfileLink(a.notFollowingText || DEFAULT_ASK_FOLLOW, account.username);
    const mid = await sendMessageWithButtons(senderId, ask, [{ title: DEFAULT_FOLLOWED_LABEL, payload: FOLLOWED_PREFIX + a.id }], token);
    await outAuto(account, senderId, ask, mid);
    await prisma.igAutomationRun.update({
      where: { id: run.id },
      data: { status: "AWAITING_FOLLOW", followState: follows === false ? "NOT_FOLLOWING" : "UNKNOWN" },
    });
  }
}

/**
 * Fluxo SIMPLES (sem botão): pessoa respondeu texto enquanto run está
 * AWAITING_FOLLOW. Retorna true quando a mensagem foi consumida pelo gate
 * (havia automação pendente) — o agente IA não deve responder por cima.
 */
async function resolveTextFollowGate(account: ResolvedAccount, senderId: string, token: string): Promise<boolean> {
  const run = await prisma.igAutomationRun.findFirst({
    where: { accountId: account.id, igCommenterId: senderId, status: "AWAITING_FOLLOW" },
    orderBy: { createdAt: "desc" },
    include: { automation: true },
  });
  if (!run || !run.automation) return false;
  const a = run.automation;
  const follows = await getUserFollowStatus(senderId, token);

  // Mesmo criterio do gate por botao: "nao consegui verificar" nao bloqueia.
  if (follows === true || follows === null) {
    const fullDm = [a.deliveredText || a.dmText, a.dmLinkUrl].filter(Boolean).join("\n");
    if (fullDm) {
      const mid = await sendMessageToUser(senderId, fullDm, token);
      await outAuto(account, senderId, fullDm, mid);
    }
    await prisma.igAutomationRun.update({ where: { id: run.id }, data: { status: "COMPLETED", followState: "FOLLOWING" } });
    console.log(`[IG] follow-gate (texto) liberado p/ ${senderId} (run ${run.id})`);
  } else {
    const ask = withProfileLink(a.notFollowingText || DEFAULT_ASK_FOLLOW, account.username);
    const mid = await sendMessageToUser(senderId, ask, token);
    await outAuto(account, senderId, ask, mid);
    await prisma.igAutomationRun.update({
      where: { id: run.id },
      data: { followState: follows === false ? "NOT_FOLLOWING" : "UNKNOWN" },
    });
  }
  return true;
}

// Reexport util pra Fase 2 (montar chamadas à Graph API).
export const igGraphBase = instagramConfig.graphBase;
