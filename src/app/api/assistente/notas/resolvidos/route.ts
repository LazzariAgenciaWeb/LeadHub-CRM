import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";

/**
 * GET /api/assistente/notas/resolvidos → "Resolvidos hoje": itens que saíram do
 * bloquinho SEM o usuário concluir na mão — prova achada pelo assistente
 * (sozinho ou confirmada em 1 toque) ou tarefa de projeto concluída. Cada um
 * com a prova; reabrir é o PATCH normal do item ({ done: false }).
 */
function startOfToday(): Date {
  const tz = process.env.SYSTEM_TIMEZONE || "America/Sao_Paulo";
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const off = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value.replace("GMT", "") || "-03:00";
  return new Date(`${day}T00:00:00${off}`);
}

export async function GET() {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const since = startOfToday();
  const rows = await prisma.assistantNote.findMany({
    where: {
      userId: auth.userId, done: true, doneAt: { gte: since },
      OR: [
        { ctxSeal: { in: ["AUTO_RESOLVED", "CONFIRMED_RESOLVED"] } },
        { events: { some: { type: "DONE", source: "PROJETO", createdAt: { gte: since } } } },
      ],
    },
    orderBy: { doneAt: "desc" },
    take: 50,
    select: { id: true, title: true, doneAt: true, doneNote: true, ctxSeal: true },
  });
  return NextResponse.json({
    items: rows.map((r) => ({
      id: r.id, title: r.title, doneAt: r.doneAt, proof: r.doneNote,
      how: r.ctxSeal === "AUTO_RESOLVED" ? "sozinho" : r.ctxSeal === "CONFIRMED_RESOLVED" ? "confirmado" : "tarefa",
    })),
  });
}
