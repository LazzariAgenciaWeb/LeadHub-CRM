import { prisma } from "@/lib/prisma";
import { normalizeText } from "./dedupe";

/**
 * Memória de longo prazo do assistente pessoal.
 *
 * O histórico da conversa cobre só as últimas 24h. O que precisa durar —
 * preferências, quem cuida do quê, como a pessoa gosta das respostas — vira um
 * fato curto em AssistantMemory e entra no prompt de TODA conversa, em qualquer
 * canal. Quem grava é o próprio assistente (ferramenta lembrar_fato) ou o
 * usuário, à mão, em Meu Perfil. Tarefas e lembretes NÃO moram aqui: são do
 * bloquinho.
 */

export const MEMORY_CATEGORIES = ["PREFERENCIA", "PESSOA", "EMPRESA", "ROTINA", "GERAL"] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const MEMORY_CATEGORY_LABEL: Record<MemoryCategory, string> = {
  PREFERENCIA: "Preferências",
  PESSOA: "Pessoas",
  EMPRESA: "Empresa",
  ROTINA: "Rotina",
  GERAL: "Geral",
};

/** Um fato é uma frase, não um texto: mantém o prompt enxuto. */
export const MEMORY_MAX_CHARS = 400;
/** Teto por usuário — passou disso, o assistente precisa enxugar antes. */
export const MEMORY_MAX_ITEMS = 150;
/** Teto do bloco injetado no prompt (as mais recentes ganham). */
const PROMPT_MAX_CHARS = 6000;

export function cleanCategory(v: unknown): MemoryCategory {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  return (MEMORY_CATEGORIES as readonly string[]).includes(s) ? (s as MemoryCategory) : "GERAL";
}

export function cleanMemoryContent(v: unknown): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, MEMORY_MAX_CHARS) : "";
}

/**
 * Parece senha/chave/token? Memória entra no prompt de toda conversa e aparece
 * na tela — segredo não é lugar pra ela. Heurística simples, de propósito.
 */
export function looksLikeSecret(text: string): boolean {
  const t = text.toLowerCase();
  // "a senha do painel é abc123", "token: xyz" — a palavra, um pouco de texto e o valor.
  if (/\b(senha|password|passwd|token|api[ _-]?key|chave (de |da )?api|secret|cvv|c[oó]digo de seguran[cç]a)\b[^.\n]{0,40}?(\s(é|eh)\s|:|=)\s*\S/.test(t)) return true;
  if (/\b(sk|pk|ghp|gho|xox[abp])[-_][a-z0-9_-]{16,}/i.test(text)) return true;
  if (/\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/.test(text)) return true; // cartão
  return false;
}

function tokenSet(s: string): Set<string> {
  return new Set(normalizeText(s).split(" ").filter((w) => w.length >= 3));
}

/** Mesmo fato dito de outro jeito? (igual, contido, ou quase as mesmas palavras) */
export function sameFact(a: string, b: string): boolean {
  const na = normalizeText(a), nb = normalizeText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 20 && nb.length >= 20 && (na.includes(nb) || nb.includes(na))) return true;
  const ta = tokenSet(a), tb = tokenSet(b);
  if (ta.size < 4 || tb.size < 4) return false;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  return inter / (ta.size + tb.size - inter) >= 0.8;
}

export type SaveMemoryResult =
  | { ok: true; id: string; content: string; category: MemoryCategory; updated: boolean }
  | { ok: false; error: string };

/** Grava um fato. Se já existe um igual/muito parecido, atualiza em vez de duplicar. */
export async function saveMemory(args: { userId: string; content: unknown; category?: unknown; source: string }): Promise<SaveMemoryResult> {
  const content = cleanMemoryContent(args.content);
  if (content.length < 5) return { ok: false, error: "Fato muito curto pra guardar." };
  if (looksLikeSecret(content)) return { ok: false, error: "Isso parece senha, chave ou dado de cartão — não guardo na memória." };
  const category = cleanCategory(args.category);

  const existing = await prisma.assistantMemory.findMany({ where: { userId: args.userId }, select: { id: true, content: true } });
  const dup = existing.find((m) => sameFact(m.content, content));
  if (dup) {
    await prisma.assistantMemory.update({ where: { id: dup.id }, data: { content, category, source: args.source } });
    return { ok: true, id: dup.id, content, category, updated: true };
  }
  if (existing.length >= MEMORY_MAX_ITEMS) {
    return { ok: false, error: `A memória está cheia (${MEMORY_MAX_ITEMS} fatos). Apague ou junte alguns antes de guardar mais.` };
  }
  const row = await prisma.assistantMemory.create({ data: { userId: args.userId, content, category, source: args.source }, select: { id: true } });
  return { ok: true, id: row.id, content, category, updated: false };
}

export async function listMemories(userId: string) {
  return prisma.assistantMemory.findMany({
    where: { userId },
    orderBy: [{ category: "asc" }, { updatedAt: "desc" }],
    select: { id: true, content: true, category: true, source: true, createdAt: true, updatedAt: true },
  });
}

/**
 * Bloco "o que você já sabe" pro system prompt. Vazio = string vazia (o prompt
 * não ganha seção nenhuma). Agrupa por categoria; se passar do teto, ficam as
 * mais recentes.
 */
export async function memoryPromptBlock(userId: string): Promise<string> {
  const rows = await prisma.assistantMemory.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: MEMORY_MAX_ITEMS,
    select: { id: true, content: true, category: true },
  });
  if (!rows.length) return "";
  const kept: typeof rows = [];
  let size = 0;
  for (const r of rows) {
    size += r.content.length + 20;
    if (size > PROMPT_MAX_CHARS) break;
    kept.push(r);
  }
  const lines: string[] = [];
  for (const cat of MEMORY_CATEGORIES) {
    const items = kept.filter((r) => cleanCategory(r.category) === cat);
    if (!items.length) continue;
    lines.push(`${MEMORY_CATEGORY_LABEL[cat]}:`);
    for (const r of items) lines.push(`- ${r.content} (id=${r.id})`);
  }
  return lines.join("\n");
}
