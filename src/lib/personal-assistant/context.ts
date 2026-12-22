import type Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/prisma";
import { getAnthropicConfig } from "@/lib/anthropic";
import { getOpenAIConfig } from "@/lib/openai";
import { getAiUsage } from "@/lib/assistant";
import { getTool } from "@/lib/assistant-tools/registry";
import { appUrl } from "@/lib/assistant-tools/types";
import { getAssistantProvider, getToolContext, runAnthropicLoop, runOpenAILoop, type LoopOut } from "./engine";
import { looksLikeSecret, memoryPromptBlock } from "./memory";
import { logNoteEvent } from "./note-events";
import { normalizeText } from "./dedupe";
import { LINKABLE_KINDS, taskInfo, validTaskIds } from "./task-links";
import { CONTEXT_KIND, CONTEXT_TOOLS, contextSinceKey } from "./suggestions";

/**
 * "O que encontrei" — pesquisa de contexto dos itens do bloquinho.
 *
 * Quando o usuário anota algo (app, WhatsApp, iPhone, Claude), o assistente
 * procura sozinho o que o GoHub já sabe do assunto e grava um bloco SEPARADO
 * dentro do item. O texto do usuário nunca é tocado.
 *
 * Regras duras:
 *  - só LEITURA: a pesquisa usa apenas as ferramentas de READ_TOOLS;
 *  - nada é enviado nem executado: ação pronta vira proposta com botão de aprovar;
 *  - nenhuma notificação: o resultado aparece dentro do item;
 *  - nunca financeiro; senha/token não entram no bloco;
 *  - roda em segundo plano (cron de 60s), com teto de tempo e de pesquisas por dia;
 *  - atrás de preferência por usuário (`context`, nasce desligada).
 */

export const USER_SOURCES = ["APP", "WHATSAPP", "IPHONE", "CLAUDE"];
export const MAX_PER_DAY = 30;
const MAX_PER_TICK = 2;
const SETTLE_MS = 15_000;          // espera o usuário terminar de digitar/editar
const ITEM_BUDGET_MS = 70_000;     // teto de tempo por item
const STALE_RUNNING_MS = 5 * 60_000;
const MAX_ITERATIONS = 6;
const MAX_TOOL_CALLS = 14;         // teto de consultas por item
const DELIVER_TOOL = "entregar_contexto";

/** Só consulta. Nenhuma destas altera dado, envia mensagem ou mexe em dinheiro. */
export const READ_TOOLS = [
  "buscar_cliente", "resumo_cliente", "linha_do_tempo_cliente",
  "listar_projetos", "listar_etapas_projeto", "listar_tarefas_projeto", "listar_comentarios_tarefa_projeto", "ver_detalhamento_projeto",
  "grupos_pendentes", "historico_grupo", "conversas_pendentes", "historico_conversa",
  "listar_emails", "ler_email",
  "buscar_lead",
  "listar_cobrancas", "fila_cobranca", "listar_servicos_cliente",
  "fila_do_dia", "listar_anotacoes", "listar_regras", "listar_usuarios",
] as const;

// ── Bloco ────────────────────────────────────────────────────────────────────

export type ContextSeal = "CONTEXT" | "OPTIONS" | "EMPTY";
export interface ContextFact { texto: string; fonte: string; data: string | null; link: string | null }
export interface ContextOption { rotulo: string; tipo: string | null; link: string | null }
export interface ContextProposal {
  tipo: "TAREFA" | "EMAIL" | "MENSAGEM";
  titulo: string;
  /** Texto pronto (mensagem/email) ou descrição da tarefa. */
  texto: string;
  /** Pra quem é (nome), quando fizer sentido. */
  para: string | null;
  /** Sugestão guardada (aprovar = executa). MENSAGEM não tem: é só copiar. */
  suggestionId: string | null;
}
export interface ContextBlock {
  v: 1;
  at: string;
  assunto: string | null;
  situacao: ContextFact[];
  opcoes: ContextOption[];
  links: { rotulo: string; url: string }[];
  proximoPasso: string | null;
  proposta: ContextProposal | null;
  matriz: { important: boolean; urgent: boolean; motivo: string | null } | null;
  tarefa: { id: string; titulo: string; link: string; vinculada: boolean } | null;
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};
const multi = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return t ? t.slice(0, max) : null;
};

/** Só links do próprio GoHub (caminho relativo ou a URL do app). O resto é descartado. */
export function cleanLink(v: unknown, base = appUrl("")): string | null {
  if (typeof v !== "string") return null;
  let u = v.trim();
  if (!u) return null;
  if (base && u.startsWith(base)) u = u.slice(base.length) || "/";
  if (!u.startsWith("/") || u.startsWith("//") || /[\s<>"']/.test(u)) return null;
  return u.slice(0, 300);
}

/** Texto cru que o modelo entregou → o que será guardado (antes de vínculo/proposta). */
export interface RawContext {
  assunto: string | null;
  situacao: ContextFact[];
  opcoes: ContextOption[];
  links: { rotulo: string; url: string }[];
  proximoPasso: string | null;
  proposta: { tipo: ContextProposal["tipo"]; titulo: string; texto: string; para: string | null; projetoId: string | null; responsavelId: string | null; emailPara: string | null; emailAssunto: string | null; responderA: string | null } | null;
  matriz: { important: boolean; urgent: boolean; motivo: string | null } | null;
  tarefaId: string | null;
  tarefaConfianca: "alta" | "media" | "baixa" | null;
}

/** Higieniza a entrega do modelo: limites, links internos, nada que pareça senha. */
export function cleanRawContext(input: unknown, base = appUrl("")): RawContext {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
  const safe = (t: string | null) => (t && !looksLikeSecret(t) ? t : null);

  const situacao: ContextFact[] = [];
  for (const f of arr(raw.situacao)) {
    const texto = safe(str(f.texto, 400));
    const fonte = str(f.fonte, 80);
    if (!texto || !fonte) continue; // sem fonte não entra
    situacao.push({ texto, fonte, data: str(f.data, 40), link: cleanLink(f.link, base) });
    if (situacao.length >= 4) break;
  }
  const opcoes: ContextOption[] = [];
  for (const o of arr(raw.opcoes)) {
    const rotulo = safe(str(o.rotulo, 160));
    if (!rotulo) continue;
    opcoes.push({ rotulo, tipo: str(o.tipo, 30), link: cleanLink(o.link, base) });
    if (opcoes.length >= 6) break;
  }
  const links: { rotulo: string; url: string }[] = [];
  for (const l of arr(raw.links)) {
    const url = cleanLink(l.url, base);
    const rotulo = str(l.rotulo, 80);
    if (!url || !rotulo || links.some((x) => x.url === url)) continue;
    links.push({ rotulo, url });
    if (links.length >= 6) break;
  }

  let proposta: RawContext["proposta"] = null;
  const p = raw.proposta && typeof raw.proposta === "object" ? (raw.proposta as Record<string, unknown>) : null;
  if (p) {
    const tipo = p.tipo === "TAREFA" || p.tipo === "EMAIL" || p.tipo === "MENSAGEM" ? p.tipo : null;
    const titulo = safe(str(p.titulo, 160));
    const texto = safe(multi(p.texto, 2000));
    if (tipo && titulo && texto) {
      proposta = { tipo, titulo, texto, para: str(p.para, 120), projetoId: str(p.projetoId, 60), responsavelId: str(p.responsavelId, 60), emailPara: str(p.emailPara, 200), emailAssunto: str(p.emailAssunto, 200), responderA: str(p.responderA, 60) };
    }
  }
  const m = raw.matriz && typeof raw.matriz === "object" ? (raw.matriz as Record<string, unknown>) : null;
  const matriz = m && typeof m.importante === "boolean" && typeof m.urgente === "boolean" ? { important: m.importante, urgent: m.urgente, motivo: str(m.motivo, 160) } : null;
  const conf = raw.tarefaConfianca === "alta" || raw.tarefaConfianca === "media" || raw.tarefaConfianca === "baixa" ? raw.tarefaConfianca : null;

  return {
    assunto: safe(str(raw.assunto, 160)),
    situacao, opcoes, links,
    proximoPasso: safe(str(raw.proximoPasso, 400)),
    proposta, matriz,
    tarefaId: str(raw.tarefaId, 60),
    tarefaConfianca: conf,
  };
}

/** Selo do item. Ambíguo vence: se listou opções, o usuário precisa escolher. */
export function sealOf(b: Pick<ContextBlock, "situacao" | "opcoes" | "links" | "proximoPasso" | "proposta">): ContextSeal {
  if (b.opcoes.length >= 2) return "OPTIONS";
  if (b.situacao.length || b.links.length || b.proximoPasso || b.proposta) return "CONTEXT";
  return "EMPTY";
}

// ── Quando pesquisar ─────────────────────────────────────────────────────────

export interface ContextNote {
  id: string; kind: string; source: string; title: string; body: string | null;
  done: boolean; archivedAt: Date | null; createdAt: Date; updatedAt: Date;
  ctxStatus: string | null; ctxText: string | null; ctxAt: Date | null;
}

export const noteText = (n: { title: string; body: string | null }) => normalizeText(`${n.title} ${n.body ?? ""}`);

const words = (s: string) => new Set(s.split(" ").filter((w) => w.length >= 3));
/** A edição mudou o assunto de verdade? (2+ palavras entraram ou saíram) */
export function changedEnough(before: string, after: string): boolean {
  if (before === after) return false;
  const a = words(before), b = words(after);
  let diff = 0;
  for (const w of a) if (!b.has(w)) diff++;
  for (const w of b) if (!a.has(w)) diff++;
  return diff >= 2;
}

/** Item que entra na pesquisa: anotado pelo usuário, aberto e que não é ideia. */
export function eligible(n: Pick<ContextNote, "kind" | "source" | "done" | "archivedAt">): boolean {
  return USER_SOURCES.includes(n.source) && n.kind !== "IDEA" && !n.done && !n.archivedAt;
}

export function needsResearch(n: ContextNote, opts: { since: Date; now?: Date }): boolean {
  const now = opts.now ?? new Date();
  if (!eligible(n)) return false;
  const text = noteText(n);
  if (words(text).size < 2) return false; // "ok", "oi" — nada pra pesquisar
  if (now.getTime() - n.updatedAt.getTime() < SETTLE_MS) return false;
  if (n.ctxStatus === "RUNNING" && n.ctxAt && now.getTime() - n.ctxAt.getTime() < STALE_RUNNING_MS) return false;
  if (n.ctxText == null) return n.createdAt >= opts.since; // novo desde que a função foi ligada
  return changedEnough(n.ctxText, text);
}

// ── Gravação (sem mexer em updatedAt) ────────────────────────────────────────
// O updatedAt do item alimenta a sincronização com os Lembretes do iPhone; se a
// pesquisa o alterasse, o iOS recarregaria a lista a cada item pesquisado.

async function writeCtx(id: string, f: { status: string; seal?: string | null; block?: ContextBlock | null; text?: string; touchAt?: boolean }) {
  const block = f.block === undefined ? undefined : f.block === null ? null : JSON.stringify(f.block);
  await prisma.$executeRaw`
    UPDATE "AssistantNote" SET
      "ctxStatus" = ${f.status},
      "ctxSeal"   = CASE WHEN ${f.seal !== undefined} THEN ${f.seal ?? null} ELSE "ctxSeal" END,
      "ctxBlock"  = CASE WHEN ${block !== undefined} THEN ${block ?? null}::jsonb ELSE "ctxBlock" END,
      "ctxText"   = CASE WHEN ${f.text !== undefined} THEN ${f.text ?? null} ELSE "ctxText" END,
      "ctxAt"     = CASE WHEN ${f.touchAt !== false} THEN NOW() ELSE "ctxAt" END
    WHERE "id" = ${id}`;
}

/** Pega o item pra pesquisar; false se outro processo já pegou. */
async function lock(id: string): Promise<boolean> {
  const stale = new Date(Date.now() - STALE_RUNNING_MS);
  const n = await prisma.$executeRaw`
    UPDATE "AssistantNote" SET "ctxStatus" = 'RUNNING', "ctxAt" = NOW()
    WHERE "id" = ${id} AND ("ctxStatus" IS NULL OR "ctxStatus" <> 'RUNNING' OR "ctxAt" IS NULL OR "ctxAt" < ${stale})`;
  return n > 0;
}

// ── Teto diário ──────────────────────────────────────────────────────────────

const dayKey = (userId: string) => `assistant_context_day:${userId}`;
const localDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.SYSTEM_TIMEZONE || "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

export function parseDayCount(value: string | null | undefined, today: string): number {
  if (!value) return 0;
  const [day, n] = value.split(":");
  return day === today ? Math.max(0, parseInt(n ?? "0", 10) || 0) : 0;
}
async function usedToday(userId: string): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key: dayKey(userId) } });
  return parseDayCount(row?.value, localDay());
}
async function countOne(userId: string) {
  const value = `${localDay()}:${(await usedToday(userId)) + 1}`;
  await prisma.setting.upsert({ where: { key: dayKey(userId) }, update: { value }, create: { key: dayKey(userId), value } });
}

// ── Prompt ───────────────────────────────────────────────────────────────────

const DELIVER_SCHEMA: Anthropic.Tool["input_schema"] = {
  type: "object",
  properties: {
    assunto: { type: "string", description: "Sobre o que é o item, em poucas palavras (cliente · assunto)." },
    situacao: {
      type: "array", description: "2 a 4 linhas com a situação ATUAL. Cada uma com fonte e data. Só fatos que as ferramentas devolveram.",
      items: { type: "object", properties: {
        texto: { type: "string" }, fonte: { type: "string", description: "Onde está: 'Tarefa do projeto', 'Grupo do WhatsApp', 'Email', 'Cobrança', 'Lead', 'Agenda', 'Bloquinho', 'Memória'…" },
        data: { type: "string", description: "Data do fato, dd/mm (com hora se souber)." }, link: { type: "string", description: "Link do GoHub devolvido pela ferramenta, se houver." },
      }, required: ["texto", "fonte"] },
    },
    opcoes: {
      type: "array", description: "SÓ quando houver mais de um candidato (dois clientes, dois projetos, duas tarefas) e não der pra saber qual: liste todos e NÃO escolha.",
      items: { type: "object", properties: { rotulo: { type: "string" }, tipo: { type: "string", description: "cliente | projeto | tarefa | pessoa | lead | cobrança" }, link: { type: "string" } }, required: ["rotulo"] },
    },
    links: { type: "array", description: "Links diretos (tarefa, conversa, cobrança) devolvidos pelas ferramentas.", items: { type: "object", properties: { rotulo: { type: "string" }, url: { type: "string" } }, required: ["rotulo", "url"] } },
    proximoPasso: { type: "string", description: "O próximo passo sugerido, em uma frase." },
    proposta: {
      type: "object", description: "Opcional: a ação já pronta pro usuário aprovar. MENSAGEM = rascunho de WhatsApp (só texto pra copiar). EMAIL = rascunho de email. TAREFA = tarefa de projeto. Nunca financeiro.",
      properties: {
        tipo: { type: "string", enum: ["MENSAGEM", "EMAIL", "TAREFA"] },
        titulo: { type: "string", description: "Uma linha: o que é a proposta." },
        texto: { type: "string", description: "Texto pronto da mensagem/email, ou a descrição da tarefa." },
        para: { type: "string", description: "Nome de quem recebe (cliente/pessoa) ou do responsável pela tarefa." },
        projetoId: { type: "string", description: "TAREFA: id do projeto (listar_projetos)." },
        responsavelId: { type: "string", description: "TAREFA: id do responsável (listar_usuarios), se souber." },
        emailPara: { type: "string", description: "EMAIL: endereço do destinatário (dispensável com responderA)." },
        emailAssunto: { type: "string" },
        responderA: { type: "string", description: "EMAIL: id do email que está sendo respondido." },
      },
      required: ["tipo", "titulo", "texto"],
    },
    matriz: { type: "object", description: "Sugestão de classificação na matriz.", properties: { importante: { type: "boolean" }, urgente: { type: "boolean" }, motivo: { type: "string" } }, required: ["importante", "urgente"] },
    tarefaId: { type: "string", description: "Id da tarefa de projeto que corresponde ao item, se houver UMA só." },
    tarefaConfianca: { type: "string", enum: ["alta", "media", "baixa"], description: "alta = cliente, projeto e assunto batem sem dúvida." },
  },
  required: ["situacao"],
};

function buildPrompt(a: { userName: string; companyName: string; now: string; memory: string }): string {
  return [
    `Você é o assistente pessoal de ${a.userName} no GoHub, sistema de gestão da empresa "${a.companyName}".`,
    `${a.userName} acabou de anotar um item no bloquinho, no meio de outra atividade, pra não esquecer. Sua tarefa: pesquisar SOZINHO o que o GoHub já sabe sobre esse assunto e entregar o contexto, pra que ele encontre tudo pronto quando abrir o item. Ele não está na conversa: não faça perguntas.`,
    ``,
    `Agora: ${a.now}.`,
    ``,
    `Como pesquisar (você só tem ferramentas de leitura):`,
    `1. Entenda o item: qual cliente, projeto, pessoa e assunto. Cruze com buscar_cliente, listar_projetos, buscar_lead e listar_usuarios.`,
    `2. Se houver MAIS DE UM candidato plausível (dois clientes de nome parecido, dois projetos, duas tarefas), NÃO escolha: devolva todos em "opcoes" e pare por aí.`,
    `3. Com o assunto identificado, procure onde fizer sentido pro item: tarefas e etapas do projeto; grupo de WhatsApp e conversa individual do cliente (últimas mensagens do assunto e quem está esperando quem); emails; lead/negociação; cobranças, serviços contratados; fila do dia (agenda); outros itens abertos do bloquinho sobre o mesmo assunto.`,
    `4. Seja econômico: no máximo ${MAX_ITERATIONS - 1} rodadas de ferramentas. Chame várias ferramentas na mesma rodada quando puder. Não pesquise o que o item não pede.`,
    `5. Termine SEMPRE chamando ${DELIVER_TOOL}, uma única vez.`,
    ``,
    `O que entregar:`,
    `- "situacao": 2 a 4 linhas curtas com o estado atual, cada uma com fonte e data. Só o que as ferramentas devolveram — nunca suponha, nunca complete de memória.`,
    `- "links": os links que as ferramentas devolveram (tarefa, conversa, cobrança). Não invente link.`,
    `- "proximoPasso": uma frase.`,
    `- "proposta", quando couber: a ação já pronta. Mensagem ou email é SEMPRE rascunho no tom do usuário, curto e educado; nada é enviado. Tarefa de projeto só com projetoId real.`,
    `- "matriz": importante? urgente? (urgente = prazo em 48h, cliente esperando ou dinheiro parado).`,
    `- "tarefaId": só se UMA tarefa de projeto corresponder ao item; "alta" apenas quando cliente, projeto e assunto batem sem dúvida.`,
    `- Se já existir outro item aberto do bloquinho sobre o mesmo assunto, diga isso numa linha de "situacao" (fonte "Bloquinho").`,
    `- Não achou nada? Entregue "situacao" vazia. Isso é uma resposta válida.`,
    `- Escreva pra uma pessoa ler: nunca coloque ids internos (códigos como "cmt78…") nos textos; eles só vão nos campos próprios (tarefaId, projetoId, responsavelId, responderA).`,
    ``,
    `Limites: nunca inclua senha, token, chave ou dado de cartão. Nunca proponha ação financeira (cobrar, dar baixa, estornar) — sobre dinheiro, só informe o que existe. Responda em português do Brasil, linguagem simples.`,
    a.memory ? `\nO QUE VOCÊ JÁ SABE (memória de longo prazo):\n${a.memory}` : "",
  ].join("\n");
}

function nowHuman(): string {
  const tz = process.env.SYSTEM_TIMEZONE || "America/Sao_Paulo";
  return new Date().toLocaleString("pt-BR", { timeZone: tz, dateStyle: "full", timeStyle: "short" });
}

// ── Pesquisa de um item ──────────────────────────────────────────────────────

export type ResearchResult = { ok: true; seal: ContextSeal } | { ok: false; error: string; skipped?: boolean };

/**
 * Pesquisa um item e grava o bloco. `force` = pedido manual ("Pesquisar agora"):
 * ignora o teto diário e vale pra qualquer item aberto do usuário.
 */
export async function researchNote(noteId: string, opts: { force?: boolean } = {}): Promise<ResearchResult> {
  const note = await prisma.assistantNote.findUnique({
    where: { id: noteId },
    select: { id: true, userId: true, companyId: true, kind: true, source: true, title: true, body: true, done: true, archivedAt: true, dueAt: true, createdAt: true, tags: true, projectTaskIds: true, matrixByUser: true, important: true, urgent: true },
  });
  if (!note) return { ok: false, error: "Item não encontrado.", skipped: true };
  if (note.done || note.archivedAt) return { ok: false, error: "Item já concluído ou arquivado.", skipped: true };
  if (!opts.force && !eligible(note)) return { ok: false, error: "Item fora da pesquisa automática.", skipped: true };
  const text = noteText(note);

  const ctx = await getToolContext(note.userId, "APP");
  if (!ctx) return { ok: false, error: "Usuário sem empresa vinculada.", skipped: true };
  if (!opts.force && (await usedToday(note.userId)) >= MAX_PER_DAY) return { ok: false, error: "Limite de pesquisas do dia atingido.", skipped: true };
  const usage = await getAiUsage(ctx.companyId);
  if (usage.quota <= 0 || usage.remaining <= 0) return { ok: false, error: "Cota mensal de IA esgotada.", skipped: true };

  const provider = await getAssistantProvider();
  const anthropic = provider.name === "anthropic" ? await getAnthropicConfig() : null;
  const openai = provider.name === "openai" ? await getOpenAIConfig() : null;
  if ((provider.name === "anthropic" && !anthropic) || (provider.name === "openai" && !openai)) return { ok: false, error: "Chave da IA não configurada.", skipped: true };

  if (!(await lock(noteId))) return { ok: false, error: "Já está sendo pesquisado.", skipped: true };
  await countOne(note.userId).catch(() => {});

  const deadline = Date.now() + ITEM_BUDGET_MS;
  let delivered: unknown = null;
  let calls = 0;
  const allowed = new Set<string>(READ_TOOLS);
  const tools: Anthropic.Tool[] = [
    ...READ_TOOLS.map((name) => getTool(name)).filter((t): t is NonNullable<typeof t> => !!t && !t.mutating && !t.confirm).map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
    { name: DELIVER_TOOL, description: "Entrega o resultado da pesquisa. Chame UMA vez, no fim.", input_schema: DELIVER_SCHEMA },
  ];
  const executeTool = async (name: string, input: Record<string, unknown>): Promise<{ content: string; isError: boolean }> => {
    if (name === DELIVER_TOOL) { delivered = input; return { content: "Recebido. Responda apenas: ok", isError: false }; }
    if (delivered) return { content: "Resultado já entregue. Encerre.", isError: true };
    if (Date.now() > deadline) return { content: `Tempo esgotado. Chame ${DELIVER_TOOL} agora com o que já tem.`, isError: true };
    if (++calls > MAX_TOOL_CALLS) return { content: `Limite de consultas atingido. Chame ${DELIVER_TOOL} agora com o que já tem.`, isError: true };
    const def = allowed.has(name) ? getTool(name) : undefined;
    // Cinto e suspensório: mesmo que o modelo peça, nada que altere dado roda aqui.
    if (!def || def.mutating || def.confirm) return { content: `Ferramenta indisponível na pesquisa: ${name}`, isError: true };
    try {
      const r = await def.run(input, ctx);
      return { content: r.ok ? `${r.message}${r.link ? `\nLink: ${r.link}` : ""}`.slice(0, 6000) : `ERRO: ${r.error}`, isError: !r.ok };
    } catch (e) {
      return { content: `ERRO: ${(e as Error)?.message ?? "erro interno"}`, isError: true };
    }
  };

  const company = await prisma.company.findUnique({ where: { id: ctx.companyId }, select: { name: true } });
  const memory = await memoryPromptBlock(note.userId).catch(() => "");
  const system = buildPrompt({ userName: ctx.userName, companyName: company?.name ?? "empresa", now: nowHuman(), memory });
  const userText = [
    `ITEM ANOTADO (${note.kind === "TASK" ? "tarefa" : note.kind === "REMINDER" ? "lembrete" : "nota"}, id=${note.id}):`,
    note.title,
    note.body ? `\n${note.body}` : "",
    note.tags.length ? `\nEtiquetas: ${note.tags.join(", ")}` : "",
    note.dueAt ? `\nPrazo: ${note.dueAt.toISOString()}` : "",
    `\nAnotado em: ${note.createdAt.toISOString()}`,
  ].join("\n");

  let out: LoopOut;
  const model = provider.name === "openai" ? provider.model || openai!.model : anthropic!.model;
  const run = (io: { history: Anthropic.MessageParam[]; text: string; tools: Anthropic.Tool[]; maxIterations: number }) =>
    provider.name === "openai"
      ? runOpenAILoop({ apiKey: openai!.apiKey, model, system, executeTool, ...io })
      : runAnthropicLoop({ config: anthropic!, system, executeTool, ...io });
  try {
    out = await run({ history: [], text: userText, tools, maxIterations: MAX_ITERATIONS });
    // Às vezes o modelo conclui em texto e esquece de entregar: uma segunda
    // chamada curta, só com a ferramenta de entrega, aproveita o que ele já achou.
    if (!delivered && out.text.trim()) {
      const again = await run({
        history: [{ role: "user", content: userText }, { role: "assistant", content: out.text }],
        text: `Você respondeu em texto, mas o resultado só vale pela ferramenta. Chame ${DELIVER_TOOL} agora com o que você encontrou. Não pesquise de novo.`,
        tools: tools.filter((t) => t.name === DELIVER_TOOL),
        maxIterations: 2,
      });
      out = { text: again.text, tokensIn: out.tokensIn + again.tokensIn, tokensOut: out.tokensOut + again.tokensOut };
    }
  } catch (e) {
    console.error("[assistente/contexto] IA:", (e as { status?: number })?.status, (e as Error)?.message);
    await writeCtx(noteId, { status: "FAILED", text });
    return { ok: false, error: "Erro na IA." };
  }
  await prisma.aiUsageLog.create({ data: { companyId: ctx.companyId, endpoint: "assistente-contexto", model, tokensPrompt: out.tokensIn, tokensCompletion: out.tokensOut, tokensTotal: out.tokensIn + out.tokensOut, userId: note.userId } }).catch(() => {});

  if (!delivered) {
    await writeCtx(noteId, { status: "FAILED", text });
    return { ok: false, error: "A pesquisa não chegou a um resultado." };
  }
  const seal = await saveResearch(noteId, delivered);
  if (!seal) return { ok: false, error: "Item não encontrado.", skipped: true };
  return { ok: true, seal };
}

/**
 * Grava o resultado de uma pesquisa no item: vínculo com tarefa, proposta e o
 * bloco "O que encontrei". Separado da chamada à IA pra poder ser testado.
 */
export async function saveResearch(noteId: string, delivered: unknown): Promise<ContextSeal | null> {
  const note = await prisma.assistantNote.findUnique({
    where: { id: noteId },
    select: { id: true, userId: true, companyId: true, kind: true, title: true, body: true, projectTaskIds: true, matrixByUser: true, important: true, urgent: true },
  });
  if (!note) return null;
  const text = noteText(note);
  const raw = cleanRawContext(delivered);

  // Vínculo com tarefa de projeto: uma só, confiança alta, sem ambiguidade e AINDA aberta
  // (tarefa já concluída antes da anotação não é prova de nada).
  let tarefa: ContextBlock["tarefa"] = null;
  if (raw.tarefaId && raw.opcoes.length < 2) {
    const [validId] = await validTaskIds([raw.tarefaId], note.companyId);
    const info = validId ? (await taskInfo([validId])).get(validId) : undefined;
    if (info) {
      const already = note.projectTaskIds.includes(info.id);
      const canLink = !already && raw.tarefaConfianca === "alta" && !info.done && LINKABLE_KINDS.has(note.kind) && note.projectTaskIds.length === 0;
      if (canLink) {
        await prisma.$executeRaw`UPDATE "AssistantNote" SET "projectTaskIds" = ARRAY[${info.id}]::text[] WHERE "id" = ${noteId} AND cardinality("projectTaskIds") = 0`;
        await logNoteEvent(noteId, "EDITED", "APP", `assistente vinculou à tarefa "${info.title}"`);
      }
      tarefa = { id: info.id, titulo: info.title, link: info.link, vinculada: already || canLink };
    }
  }

  // Proposta: tarefa e email viram sugestão guardada (aprovar = executa); mensagem é só texto.
  await prisma.assistantSuggestion.updateMany({ where: { userId: note.userId, kind: CONTEXT_KIND, status: "PENDING", dedupeKey: { startsWith: `ctx:${noteId}:` } }, data: { status: "EXPIRED", resolvedAt: new Date() } });
  let proposta: ContextProposal | null = null;
  if (raw.proposta) {
    const p = raw.proposta;
    let tool: (typeof CONTEXT_TOOLS)[number] | null = null;
    let input: Record<string, unknown> = {};
    if (p.tipo === "TAREFA" && p.projetoId) {
      tool = "criar_tarefa_projeto";
      input = { projetoId: p.projetoId, title: p.titulo, description: p.texto, ...(p.responsavelId ? { assigneeId: p.responsavelId } : {}) };
    } else if (p.tipo === "EMAIL" && (p.emailPara || p.responderA)) {
      tool = "criar_rascunho_email";
      input = { texto: p.texto, ...(p.emailPara ? { para: p.emailPara } : {}), ...(p.emailAssunto ? { assunto: p.emailAssunto } : {}), ...(p.responderA ? { responderA: p.responderA } : {}) };
    }
    let suggestionId: string | null = null;
    if (tool) {
      const s = await prisma.assistantSuggestion.create({
        data: { userId: note.userId, kind: CONTEXT_KIND, title: p.titulo.slice(0, 200), detail: p.texto, tool, input: input as object, dedupeKey: `ctx:${noteId}:${Date.now().toString(36)}` },
        select: { id: true },
      }).catch((e) => { console.error("[assistente/contexto] proposta:", e); return null; });
      suggestionId = s?.id ?? null;
    }
    // Tarefa/email sem dado suficiente pra executar não vira botão; mensagem é sempre só copiar.
    if (p.tipo === "MENSAGEM" || suggestionId) proposta = { tipo: p.tipo, titulo: p.titulo, texto: p.texto, para: p.para, suggestionId };
  }

  const block: ContextBlock = {
    v: 1, at: new Date().toISOString(),
    assunto: raw.assunto, situacao: raw.situacao, opcoes: raw.opcoes, links: raw.links,
    proximoPasso: raw.opcoes.length >= 2 ? null : raw.proximoPasso,
    proposta: raw.opcoes.length >= 2 ? null : proposta,
    // Só sugere quando o usuário não classificou e a sugestão é diferente do que está.
    matriz: !note.matrixByUser && raw.matriz && (raw.matriz.important !== note.important || raw.matriz.urgent !== note.urgent) ? raw.matriz : null,
    tarefa,
  };
  const seal = sealOf(block);
  await writeCtx(noteId, { status: "DONE", seal, block, text });
  return seal;
}

// ── Fila (cron de 60s) ───────────────────────────────────────────────────────

/** Usuários com a pesquisa ligada → desde quando. */
async function enabledUsers(): Promise<Map<string, Date>> {
  const rows = await prisma.setting.findMany({ where: { key: { startsWith: "assistant_proactive:" }, value: { contains: '"context":true' } }, select: { key: true } });
  const ids = rows.map((r) => r.key.slice("assistant_proactive:".length)).filter(Boolean);
  if (!ids.length) return new Map();
  const since = await prisma.setting.findMany({ where: { key: { in: ids.map(contextSinceKey) } } });
  const map = new Map<string, Date>();
  for (const id of ids) {
    const v = since.find((s) => s.key === contextSinceKey(id))?.value;
    const d = v ? new Date(v) : null;
    map.set(id, d && !Number.isNaN(d.getTime()) ? d : new Date());
  }
  return map;
}

/** Pesquisa os itens que estão esperando. Poucos por vez: o cron volta em 60s. */
export async function runContextQueue(): Promise<{ researched: number; failed: number }> {
  const users = await enabledUsers();
  let researched = 0, failed = 0;
  const started = Date.now();
  for (const [userId, since] of users) {
    if (researched + failed >= MAX_PER_TICK) break;
    const notes = await prisma.assistantNote.findMany({
      where: { userId, done: false, archivedAt: null, kind: { not: "IDEA" }, source: { in: USER_SOURCES }, OR: [{ createdAt: { gte: since } }, { ctxText: { not: null } }] },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, kind: true, source: true, title: true, body: true, done: true, archivedAt: true, createdAt: true, updatedAt: true, ctxStatus: true, ctxText: true, ctxAt: true },
    });
    for (const n of notes) {
      if (researched + failed >= MAX_PER_TICK || Date.now() - started > 100_000) break;
      if (!needsResearch(n, { since })) continue;
      const r = await researchNote(n.id).catch((e) => { console.error("[assistente/contexto]", e); return { ok: false as const, error: "erro", skipped: false }; });
      if (r.ok) researched++;
      else if (!r.skipped) failed++;
      else if (r.error.startsWith("Limite") || r.error.startsWith("Cota") || r.error.startsWith("Chave")) break;
    }
  }
  return { researched, failed };
}

/** Pedido manual ("Pesquisar agora" no item): marca e pesquisa já. */
export async function requestContext(userId: string, noteId: string): Promise<ResearchResult> {
  const own = await prisma.assistantNote.findFirst({ where: { id: noteId, userId }, select: { id: true } });
  if (!own) return { ok: false, error: "Item não encontrado." };
  return researchNote(noteId, { force: true });
}
