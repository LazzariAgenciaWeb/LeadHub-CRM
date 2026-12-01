import { prisma } from "@/lib/prisma";

/**
 * "🔥 Cliente abriu o link — ligar agora" (Task.source = AUTO_LINK_OPEN) só vale
 * enquanto está quente. Passadas 48h sem ninguém concluir, a tarefa se fecha
 * sozinha com uma nota — senão acumula na fila do dia como cobrança fantasma
 * (em 01/12/2026 havia alertas de 17/11 ainda abertos).
 *
 * Não pontua na gamificação: quem fecha é o sistema, não o vendedor.
 * Se o cliente abrir o link de novo, o click cria uma tarefa nova (o cooldown
 * só olha tarefas abertas).
 */
export const HOT_TASK_TTL_HOURS = 48;

export async function expireStaleHotTasks(now = new Date()): Promise<{ expired: number }> {
  const cut = new Date(now.getTime() - HOT_TASK_TTL_HOURS * 3600_000);
  const stale = await prisma.task.findMany({
    where: { source: "AUTO_LINK_OPEN", done: false, createdAt: { lt: cut } },
    select: { id: true, notes: true },
    take: 200,
  });
  for (const t of stale) {
    await prisma.task.update({
      where: { id: t.id },
      data: {
        done: true,
        doneAt: now,
        notes: [t.notes, `Fechada automaticamente: sinal quente expirou após ${HOT_TASK_TTL_HOURS}h sem retorno.`].filter(Boolean).join("\n\n"),
      },
    });
  }
  return { expired: stale.length };
}
