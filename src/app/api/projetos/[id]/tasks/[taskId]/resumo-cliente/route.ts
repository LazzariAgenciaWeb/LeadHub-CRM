import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { getOpenAIConfig, chatCompletion } from "@/lib/openai";
import { readChecklist, sanitizeComments } from "@/lib/checklist";

// POST /api/projetos/[id]/tasks/[taskId]/resumo-cliente
// Rascunha, em linguagem de cliente, o que foi feito nesta tarefa — a partir do
// título, descritivo, checklist e atualizações visíveis. NÃO grava: o texto
// volta pro editor, a equipe revisa e salva. Vai pro relatório do mês.
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string; taskId: string }> }) {
  const session = await getEffectiveSession();
  const user = session?.user as { role?: string; companyId?: string; permissions?: { canUseAI?: boolean } } | undefined;
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  if (user.role === "CLIENT") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });

  const { id, taskId } = await params;
  const task = await prisma.projectTask.findUnique({
    where: { id: taskId },
    select: {
      projectId: true, title: true, description: true, stage: true, checklist: true, comments: true, tags: true,
      project: { select: { name: true, setor: { select: { companyId: true } } } },
      projectService: { select: { name: true, service: { select: { name: true } } } },
    },
  });
  if (!task || task.projectId !== id) return NextResponse.json({ error: "Tarefa não encontrada" }, { status: 404 });
  if (user.role !== "SUPER_ADMIN" && task.project.setor.companyId !== user.companyId) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  const config = await getOpenAIConfig();
  if (!config) return NextResponse.json({ error: "IA não configurada (OpenAI em Configurações → Integrações)." }, { status: 503 });

  const limpa = (s: string | null | undefined) => (s ?? "").replace(/\[\[img:[^\]]+\]\]/g, "").trim();
  const check = readChecklist(task.checklist);
  const coments = (sanitizeComments(task.comments) ?? []).filter((c) => c.vis !== false && c.by !== "client").slice(-8);
  const etapa = task.projectService ? (task.projectService.name || task.projectService.service?.name) : task.stage;

  const contexto = [
    `Projeto: ${task.project.name}`,
    etapa ? `Etapa: ${etapa}` : "",
    task.tags.length ? `Tipo: ${task.tags.join(", ")}` : "",
    `Tarefa: ${task.title}`,
    limpa(task.description) ? `Descritivo (escrito pela equipe):\n${limpa(task.description).slice(0, 3000)}` : "",
    check.length ? `Checklist:\n${check.map((c) => `${c.done ? "[feito]" : "[a fazer]"} ${c.text}`).join("\n")}` : "",
    coments.length ? `Atualizações:\n${coments.map((c) => `- ${limpa(c.text).slice(0, 400)}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");

  const texto = await chatCompletion(config, [
    {
      role: "system",
      content: `Você escreve o relatório mensal que uma agência de marketing digital manda pro cliente (dono de pequena empresa, sem conhecimento técnico).
Resuma o trabalho desta tarefa em 2 a 3 frases curtas, em português do Brasil, falando com o cliente ("fizemos", "seu site", "sua página").
- Diga o que foi feito e por que isso ajuda o negócio dele, em palavras simples.
- Troque jargão por linguagem comum (ex.: "SEO" → "aparecer melhor no Google"; "deploy" → "colocar no ar"; "GMB/GBP" → "perfil da empresa no Google").
- Use só o que está nas informações. Não invente resultados, números, prazos nem promessas.
- Sem títulos, listas, emojis ou aspas. Só o texto.`,
    },
    { role: "user", content: contexto },
  ], { maxTokens: 300, temperature: 0.3 });

  if (!texto?.trim()) return NextResponse.json({ error: "A IA não respondeu. Tente de novo." }, { status: 502 });
  return NextResponse.json({ texto: texto.trim().replace(/^"|"$/g, "") });
}
