import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { parseTags } from "@/lib/personal-assistant/tags";
import { logNoteEvent } from "@/lib/personal-assistant/note-events";
import { reconcileTaskNotes, taskInfo } from "@/lib/personal-assistant/task-links";

/**
 * GET  /api/assistente/notas?kind=&done=1  → bloquinho do usuário
 * POST /api/assistente/notas { kind, title, body?, dueAt? } → cria direto (sem IA)
 */
const KINDS = new Set(["IDEA", "NOTE", "REMINDER", "TASK"]);

export async function GET(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const kind = req.nextUrl.searchParams.get("kind");
  const includeDone = req.nextUrl.searchParams.get("done") === "1";
  const archived = req.nextUrl.searchParams.get("archived"); // "1" = só arquivados; "all" = todos
  const origem = req.nextUrl.searchParams.get("origem"); // "meu" | "rotinas"
  const tag = req.nextUrl.searchParams.get("tag")?.trim().toLowerCase();
  await reconcileTaskNotes(auth.userId).catch(() => {}); // aviso de tarefa já concluída some na hora
  const rows = await prisma.assistantNote.findMany({
    where: {
      userId: auth.userId,
      ...(kind && KINDS.has(kind) ? { kind } : {}),
      ...(includeDone ? {} : { done: false }),
      ...(archived === "1" ? { archivedAt: { not: null } } : archived === "all" ? {} : { archivedAt: null }),
      ...(origem === "meu" ? { source: { in: ["APP", "WHATSAPP", "IPHONE", "CLAUDE"] } } : origem === "rotinas" ? { source: { in: ["MCP", "WEBHOOK"] } } : {}),
      ...(tag ? { tags: { has: tag } } : {}),
    },
    orderBy: [{ done: "asc" }, { urgent: "desc" }, { important: "desc" }, { dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
    take: 200,
    include: { events: { orderBy: { createdAt: "asc" }, select: { id: true, type: true, detail: true, source: true, createdAt: true } } },
  });
  // "Abrir tarefa": título + link de cada tarefa de projeto ligada ao item.
  const info = await taskInfo(rows.flatMap((r) => r.projectTaskIds));
  // Delegado: status do chamado do responsável (acompanhamento na matriz).
  const tIds = rows.map((r) => r.delegatedTicketId).filter((x): x is string => !!x);
  const tickets = tIds.length ? await prisma.ticket.findMany({ where: { id: { in: tIds } }, select: { id: true, status: true } }) : [];
  const tStatus = new Map(tickets.map((t) => [t.id, t.status]));
  // "O que encontrei": estado da proposta guardada (aprovada, dispensada…).
  const sIds = rows.map((r) => (r.ctxBlock as { proposta?: { suggestionId?: string | null } | null } | null)?.proposta?.suggestionId).filter((x): x is string => !!x);
  const sRows = sIds.length ? await prisma.assistantSuggestion.findMany({ where: { id: { in: sIds }, userId: auth.userId }, select: { id: true, status: true, result: true } }) : [];
  const sMap = new Map(sRows.map((s) => [s.id, { status: s.status, result: s.result }]));
  return NextResponse.json(rows.map((r) => ({
    ...r,
    ctxText: undefined, // interno: só serve pra saber se a edição mudou o assunto
    ctxProposal: sMap.get((r.ctxBlock as { proposta?: { suggestionId?: string | null } | null } | null)?.proposta?.suggestionId ?? "") ?? null,
    projectTasks: r.projectTaskIds.map((id) => info.get(id)).filter(Boolean),
    delegated: r.delegatedTicketId ? { ticketId: r.delegatedTicketId, link: `/chamados/${r.delegatedTicketId}`, to: r.delegatedToName, at: r.delegatedAt, status: tStatus.get(r.delegatedTicketId) ?? null }
      // Tarefa de projeto reatribuída (sem chamado): acompanha pela própria tarefa.
      : r.delegatedAt ? { ticketId: null, link: info.get(r.projectTaskIds[0])?.link ?? "/projetos", to: r.delegatedToName, at: r.delegatedAt, status: "TASK", task: true }
      : null,
  })));
}

export async function POST(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  const kind = KINDS.has(body?.kind) ? body.kind : "NOTE";
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  if (!title) return NextResponse.json({ error: "Título obrigatório" }, { status: 400 });
  const dueAt = body?.dueAt ? new Date(body.dueAt) : null;
  if (dueAt && Number.isNaN(dueAt.getTime())) return NextResponse.json({ error: "dueAt inválido" }, { status: 400 });
  const me = await prisma.user.findUnique({ where: { id: auth.userId }, select: { companyId: true } });
  const row = await prisma.assistantNote.create({
    data: {
      userId: auth.userId, companyId: me?.companyId ?? null, kind, title, body: typeof body?.body === "string" ? body.body.trim() || null : null, dueAt, source: "APP", tags: parseTags(body?.tags),
      important: typeof body?.important === "boolean" ? body.important : true,
      urgent: typeof body?.urgent === "boolean" ? body.urgent : (!!dueAt && dueAt.getTime() - Date.now() < 48 * 3600_000),
    },
  });
  await logNoteEvent(row.id, "CREATED", "APP");
  return NextResponse.json(row, { status: 201 });
}
