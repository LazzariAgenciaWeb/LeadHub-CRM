import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { extractLinkPreview } from "@/lib/link-preview";

/**
 * Backfill idempotente (2026-12-18): o preview de link (título, descrição e
 * miniatura que o WhatsApp de quem mandou já entrega) sempre chegou no webhook
 * dentro de `extendedTextMessage`, mas a gente lia só o `.text` e guardava o
 * resto enterrado no rawPayload.
 *
 * Daqui pra frente o webhook grava sozinho. Esta rota recupera o histórico:
 * varre as mensagens com link que ainda não têm linkPreview e preenche a partir
 * do rawPayload — sem buscar nada na internet.
 *
 * Por que SQL cru pra achar as candidatas:
 *  - filtrar coluna Json por NULL pelo Prisma exige a sentinela `Prisma.DbNull`,
 *    que dentro do bundle do Next não foi reconhecida (a query voltava vazia
 *    mesmo com candidatas no banco);
 *  - e buscar `rawPayload` de 500 mensagens de uma vez carrega dezenas de MB na
 *    memória. Aqui pegamos só os ids e lemos um payload por vez.
 *
 * Converge: mensagem já processada deixa de casar. Rode até `examinadas` vir 0.
 *
 * ?limit=  quantas por chamada (padrão 200, teto 1000).
 *
 * Protegido por CRON_SECRET, igual aos demais jobs internos.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  const limit = Math.min(1000, Math.max(1, parseInt(req.nextUrl.searchParams.get("limit") ?? "200", 10) || 200));

  // Candidatas: tem link no corpo e ainda não tem preview gravado.
  const ids = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Message"
    WHERE "linkPreview" IS NULL AND body LIKE '%http%'
    ORDER BY "receivedAt" DESC
    LIMIT ${limit}
  `;

  let comPreview = 0;
  let comThumb = 0;
  let semPreview = 0;

  for (const { id } of ids) {
    const m = await prisma.message.findUnique({ where: { id }, select: { rawPayload: true } });
    const raw = m?.rawPayload as any;
    // rawPayload do webhook: { event, instance, data: { key, message } }.
    const message = raw?.data?.message ?? raw?.message ?? null;
    const { preview, thumb } = extractLinkPreview(message);

    if (!preview) {
      // Sem preview no payload (link cru, histórico antigo sem rawPayload...).
      // Carimba um marcador pra não reexaminar a mesma mensagem toda rodada.
      await prisma.message.update({
        where: { id },
        data: { linkPreview: { semPreview: true } as any },
      }).catch(() => {});
      semPreview++;
      continue;
    }

    await prisma.message.update({
      where: { id },
      data: { linkPreview: preview as any, ...(thumb ? { linkThumb: thumb } : {}) },
    }).catch(() => {/* mensagem some entre a leitura e o update — não crítico */});

    comPreview++;
    if (thumb) comThumb++;
  }

  return NextResponse.json({
    ok: true,
    examinadas: ids.length,
    comPreview,
    comThumb,
    semPreview,
    dica: ids.length === limit ? "Ainda tem fila — rode de novo." : "Acabou a fila.",
  });
}
