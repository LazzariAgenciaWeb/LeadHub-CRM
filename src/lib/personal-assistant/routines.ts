import { prisma } from "@/lib/prisma";
import { getAnthropicConfig, anthropicClient } from "@/lib/anthropic";
import { getOpenAIConfig } from "@/lib/openai";
import { getAiUsage } from "@/lib/assistant";
import { getAssistantProvider } from "./engine";
import { getRoutingConfig, isCheaper } from "./routing";
import { cleanCategory, cleanMemoryContent, looksLikeSecret, sameFact, MEMORY_CATEGORY_LABEL } from "./memory";
import { getProactivePrefs, storeCandidates, type SuggestionCandidate } from "./suggestions";

/**
 * Aprender rotinas: uma vez por semana o assistente relê o que o usuário
 * escreveu pra ele (app + WhatsApp) e procura hábitos e preferências que se
 * REPETEM e ainda não estão na memória. O que achar vira sugestão
 * ("Percebi que… Guardo na memória?") — nada entra na memória sem o usuário
 * aprovar.
 *
 * Custo: 1 chamada curta por semana por usuário, no modelo mais barato
 * disponível. Fica registrada no consumo (endpoint `assistente-rotinas`), sem
 * descontar da cota de interações.
 */

const EVERY_DAYS = 7;
const LOOKBACK_DAYS = 21;
const MIN_MESSAGES = 12;
const MAX_MESSAGES = 120;
const MSG_MAX_CHARS = 280;
const MAX_FACTS = 2;

const lastRunKey = (userId: string) => `assistant_routines_at:${userId}`;

export interface RoutineFact { fato: string; categoria: string; evidencia?: string }

const SYSTEM = [
  "Você analisa as mensagens que um usuário mandou ao assistente pessoal dele e identifica HÁBITOS, ROTINAS e PREFERÊNCIAS estáveis que valem ser lembrados pra sempre.",
  "Regras:",
  "- Só o que aparece em pelo menos DUAS mensagens diferentes, ou que o usuário declara como regra dele (\"sempre\", \"toda segunda\", \"prefiro\", \"não gosto\").",
  "- Fatos duráveis: como ele gosta de trabalhar, horários, quem cuida do quê, o que ele faz toda semana/mês, como prefere as respostas.",
  "- NÃO inclua: tarefas, lembretes e prazos pontuais; coisas de um dia só; dados de clientes específicos que mudam; senhas, chaves, valores em dinheiro, dados de cartão ou documentos.",
  "- NÃO repita o que já está na memória (lista fornecida).",
  "- Cada fato em uma frase curta, em português, na terceira pessoa, sem o nome dele (ex.: \"Revisa o financeiro toda sexta à tarde\").",
  `- No máximo ${MAX_FACTS} fatos. Se não houver nada sólido, devolva lista vazia — é o resultado mais comum e é o certo.`,
  'Responda SOMENTE com JSON: {"fatos":[{"fato":"...","categoria":"PREFERENCIA|PESSOA|EMPRESA|ROTINA|GERAL","evidencia":"o que ele disse, resumido"}]}',
].join("\n");

export function buildRoutinePrompt(messages: { content: string; at: Date }[], memories: string[]): string {
  const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: process.env.SYSTEM_TIMEZONE || "America/Sao_Paulo", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return [
    "JÁ ESTÁ NA MEMÓRIA:",
    memories.length ? memories.map((m) => `- ${m}`).join("\n") : "(nada ainda)",
    "",
    `MENSAGENS DO USUÁRIO (últimos ${LOOKBACK_DAYS} dias, da mais antiga pra mais nova):`,
    ...messages.map((m) => `[${fmt.format(m.at)}] ${m.content.replace(/\s+/g, " ").trim().slice(0, MSG_MAX_CHARS)}`),
  ].join("\n");
}

/** Lê a resposta do modelo com tolerância (cerca de código, texto em volta). Nunca lança. */
export function parseRoutineFacts(text: string): RoutineFact[] {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let data: unknown;
  try { data = JSON.parse(text.slice(start, end + 1)); } catch { return []; }
  const list = (data as { fatos?: unknown })?.fatos;
  if (!Array.isArray(list)) return [];
  const out: RoutineFact[] = [];
  for (const item of list) {
    const raw = item as { fato?: unknown; categoria?: unknown; evidencia?: unknown };
    if (typeof raw?.fato !== "string") continue;
    const fato = cleanMemoryContent(raw.fato);
    if (fato.length < 8 || looksLikeSecret(fato)) continue;
    if (out.some((o) => sameFact(o.fato, fato))) continue;
    out.push({ fato, categoria: cleanCategory(raw.categoria), evidencia: typeof raw.evidencia === "string" ? raw.evidencia.replace(/\s+/g, " ").trim().slice(0, 200) : undefined });
    if (out.length >= MAX_FACTS) break;
  }
  return out;
}

/** Fatos → sugestões, tirando o que já é sabido ou já foi sugerido (e dispensado). */
export function factsToCandidates(facts: RoutineFact[], known: string[]): SuggestionCandidate[] {
  return facts
    .filter((f) => !known.some((k) => sameFact(k, f.fato)))
    .map((f) => ({
      kind: "MEMORIA" as const,
      title: `Percebi: ${f.fato.replace(/\.$/, "")}. Guardo na memória?`,
      detail: [f.evidencia ? `De onde tirei: ${f.evidencia}` : null, `Categoria: ${MEMORY_CATEGORY_LABEL[cleanCategory(f.categoria)] ?? "Geral"}. Aprovando, passo a levar isso em conta nas conversas.`].filter(Boolean).join("\n"),
      tool: "lembrar_fato" as const,
      input: { fato: f.fato, categoria: f.categoria },
      dedupeKey: `mem:${f.fato.toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim().slice(0, 120)}`,
    }));
}

/** Uma chamada curta, no provedor do assistente e no modelo mais barato disponível. */
async function askModel(system: string, user: string): Promise<{ text: string; model: string; tokensIn: number; tokensOut: number } | null> {
  const provider = await getAssistantProvider();
  if (provider.name === "openai") {
    const config = await getOpenAIConfig();
    if (!config) return null;
    const model = provider.model || config.model;
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 600, temperature: 0.2, response_format: { type: "json_object" } }),
    });
    if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    return { text: j.choices?.[0]?.message?.content ?? "", model, tokensIn: j.usage?.prompt_tokens ?? 0, tokensOut: j.usage?.completion_tokens ?? 0 };
  }
  const config = await getAnthropicConfig();
  if (!config) return null;
  const routing = await getRoutingConfig();
  const call = async (model: string) => {
    const res = await anthropicClient(config).messages.create({ model, max_tokens: 600, system, messages: [{ role: "user", content: user }] });
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return { text, model, tokensIn: res.usage?.input_tokens ?? 0, tokensOut: res.usage?.output_tokens ?? 0 };
  };
  if (!isCheaper(routing.fastModel, config.model)) return call(config.model);
  try {
    return await call(routing.fastModel);
  } catch (e) {
    if (![400, 403, 404].includes((e as { status?: number })?.status ?? 0)) throw e;
    return call(config.model);
  }
}

/**
 * Roda no máximo 1x a cada 7 dias por usuário. Devolve quantas sugestões
 * criou. Erro de IA não propaga pra quem chama (o resumo da manhã).
 */
export async function maybeLearnRoutines(args: { userId: string; companyId: string; force?: boolean }): Promise<{ ran: boolean; created: number; reason?: string }> {
  const { userId, companyId } = args;
  if (!(await getProactivePrefs(userId)).learn) return { ran: false, created: 0, reason: "desligado" };
  const now = new Date();
  const last = await prisma.setting.findUnique({ where: { key: lastRunKey(userId) } });
  if (!args.force && last && now.getTime() - new Date(last.value).getTime() < EVERY_DAYS * 86_400_000) return { ran: false, created: 0, reason: "ainda não passou uma semana" };

  const turns = await prisma.assistantTurn.findMany({
    where: { userId, role: "user", channel: { in: ["APP", "WHATSAPP"] }, createdAt: { gte: new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000) } },
    orderBy: { createdAt: "desc" },
    take: MAX_MESSAGES,
    select: { content: true, createdAt: true },
  });
  if (turns.length < MIN_MESSAGES) return { ran: false, created: 0, reason: "poucas mensagens" };

  const usage = await getAiUsage(companyId);
  if (usage.quota <= 0 || usage.remaining <= 0) return { ran: false, created: 0, reason: "sem cota de IA" };

  // Marca ANTES de chamar: se a IA falhar, tenta só na semana seguinte (sem tempestade de novas tentativas).
  const stamp = now.toISOString();
  await prisma.setting.upsert({ where: { key: lastRunKey(userId) }, update: { value: stamp }, create: { key: lastRunKey(userId), value: stamp } });

  try {
    const [memories, previous] = await Promise.all([
      prisma.assistantMemory.findMany({ where: { userId }, select: { content: true }, orderBy: { updatedAt: "desc" }, take: 150 }),
      prisma.assistantSuggestion.findMany({ where: { userId, kind: "MEMORIA" }, select: { input: true }, orderBy: { createdAt: "desc" }, take: 100 }),
    ]);
    const known = [
      ...memories.map((m) => m.content),
      ...previous.map((p) => (p.input as { fato?: unknown } | null)?.fato).filter((x): x is string => typeof x === "string"),
    ];
    const prompt = buildRoutinePrompt(turns.reverse().map((t) => ({ content: t.content, at: t.createdAt })), memories.map((m) => m.content));
    const out = await askModel(SYSTEM, prompt);
    if (!out) return { ran: false, created: 0, reason: "IA não configurada" };
    await prisma.aiUsageLog.create({
      data: { companyId, endpoint: "assistente-rotinas", model: out.model, tokensPrompt: out.tokensIn, tokensCompletion: out.tokensOut, tokensTotal: out.tokensIn + out.tokensOut, userId },
    }).catch((e) => console.error("[assistente/rotinas] usage log:", e));
    const created = await storeCandidates(userId, factsToCandidates(parseRoutineFacts(out.text), known), MAX_FACTS);
    return { ran: true, created };
  } catch (e) {
    console.error("[assistente/rotinas]", e);
    return { ran: true, created: 0, reason: "erro na IA" };
  }
}
