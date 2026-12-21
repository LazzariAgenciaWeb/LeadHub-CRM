import { prisma } from "@/lib/prisma";
import { type ToolDef, ok, fail, appUrl } from "./types";
import { MEMORY_CATEGORIES, MEMORY_CATEGORY_LABEL, cleanCategory, cleanMemoryContent, listMemories, looksLikeSecret, saveMemory } from "@/lib/personal-assistant/memory";

/**
 * Memória de longo prazo: fatos duráveis sobre o usuário e a empresa. Diferente
 * do bloquinho (coisas a FAZER ou a lembrar numa data), aqui mora o que vale
 * pra sempre — e entra sozinho no contexto de toda conversa.
 */

const CATEGORY_PROP = {
  type: "string",
  enum: [...MEMORY_CATEGORIES],
  description: "PREFERENCIA (como o usuário gosta das coisas/respostas), PESSOA (quem é quem, quem cuida do quê), EMPRESA (como a empresa funciona, decisões tomadas), ROTINA (hábitos e horários), GERAL.",
} as const;

export const lembrarFato: ToolDef<{ fato: string; categoria?: string }> = {
  name: "lembrar_fato",
  description:
    "Guarda na MEMÓRIA DE LONGO PRAZO um fato durável sobre o usuário ou a empresa, pra valer em todas as conversas futuras (app e WhatsApp). Use quando o usuário disser 'lembra que…', 'sempre…', 'eu prefiro…', 'a partir de agora…', ou quando ele revelar algo estável que muda como você deve agir (preferência, quem cuida do quê, decisão tomada, hábito). NÃO use pra tarefa, lembrete com data ou ideia (isso é bloquinho: anotar/criar_lembrete/criar_tarefa_pessoal), nem pra algo que só vale hoje. Nunca guarde senha, chave, token ou dado de cartão. Escreva o fato em UMA frase completa, na terceira pessoa, que faça sentido sozinha daqui a meses. Se já existir um fato igual, ele é atualizado (não duplica).",
  input_schema: {
    type: "object",
    properties: {
      fato: { type: "string", description: "Uma frase completa e autoexplicativa. Ex.: 'Prefere respostas curtas, em tópicos.' / 'A Kelly cuida do financeiro e das cobranças.' / 'Não agenda reunião antes das 9h.'" },
      categoria: CATEGORY_PROP,
    },
    required: ["fato"],
  },
  mutating: true,
  run: async ({ fato, categoria }, ctx) => {
    const r = await saveMemory({ userId: ctx.userId, content: fato, category: categoria, source: ctx.channel });
    if (!r.ok) return fail(r.error);
    return ok(`🧠 ${r.updated ? "Memória atualizada" : "Guardado na memória"}: "${r.content}" (id=${r.id})`, { link: appUrl("/configuracoes?secao=meu-perfil") });
  },
};

export const listarMemorias: ToolDef<Record<string, never>> = {
  name: "listar_memorias",
  description: "Lista tudo que está na memória de longo prazo do usuário, com os ids. Use quando ele perguntar 'o que você sabe sobre mim?', 'o que você lembra?' ou antes de atualizar/esquecer um fato.",
  input_schema: { type: "object", properties: {} },
  run: async (_i, ctx) => {
    const rows = await listMemories(ctx.userId);
    if (!rows.length) return ok("A memória está vazia.", { data: [] });
    const lines: string[] = [];
    for (const cat of MEMORY_CATEGORIES) {
      const items = rows.filter((r) => cleanCategory(r.category) === cat);
      if (!items.length) continue;
      lines.push(`${MEMORY_CATEGORY_LABEL[cat]}:`);
      for (const r of items) lines.push(`- ${r.content} · id=${r.id}`);
    }
    return ok(lines.join("\n"), { data: rows });
  },
};

export const atualizarMemoria: ToolDef<{ id: string; fato?: string; categoria?: string }> = {
  name: "atualizar_memoria",
  description: "Corrige um fato da memória de longo prazo pelo id (o id aparece na lista de memórias do contexto ou em listar_memorias). Use quando o usuário disser que algo mudou ('agora quem cuida disso é o João').",
  input_schema: {
    type: "object",
    properties: { id: { type: "string" }, fato: { type: "string", description: "Novo texto do fato (frase completa)." }, categoria: CATEGORY_PROP },
    required: ["id"],
  },
  mutating: true,
  run: async ({ id, fato, categoria }, ctx) => {
    const m = await prisma.assistantMemory.findFirst({ where: { id, userId: ctx.userId }, select: { id: true } });
    if (!m) return fail("Memória não encontrada.");
    const data: { content?: string; category?: string; source: string } = { source: ctx.channel };
    if (fato !== undefined) {
      const content = cleanMemoryContent(fato);
      if (content.length < 5) return fail("Fato muito curto.");
      if (looksLikeSecret(content)) return fail("Isso parece senha, chave ou dado de cartão — não guardo na memória.");
      data.content = content;
    }
    if (categoria !== undefined) data.category = cleanCategory(categoria);
    const row = await prisma.assistantMemory.update({ where: { id }, data, select: { content: true } });
    return ok(`🧠 Memória atualizada: "${row.content}"`);
  },
};

export const esquecerMemoria: ToolDef<{ id: string }> = {
  name: "esquecer_memoria",
  description: "Apaga um fato da memória de longo prazo pelo id. Use quando o usuário disser 'esquece isso', 'não é mais assim', 'apaga da memória'.",
  input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  mutating: true,
  run: async ({ id }, ctx) => {
    const m = await prisma.assistantMemory.findFirst({ where: { id, userId: ctx.userId }, select: { id: true, content: true } });
    if (!m) return fail("Memória não encontrada.");
    await prisma.assistantMemory.delete({ where: { id } });
    return ok(`🧠 Esquecido: "${m.content}"`);
  },
};

export const memoriaTools: ToolDef[] = [lembrarFato, listarMemorias, atualizarMemoria, esquecerMemoria];
