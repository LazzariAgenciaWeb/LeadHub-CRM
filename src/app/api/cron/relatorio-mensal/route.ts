import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { inReminderWindow } from "@/lib/approval";
import { mesAtualBR } from "@/lib/client-report";
import { enviarRelatorioNoGrupo, mesAnterior } from "@/lib/client-report-send";

/**
 * GET/POST /api/cron/relatorio-mensal
 *
 * No 1º dia útil do mês (9h–18h, Brasília), manda no grupo de cada cliente com
 * "Enviar no grupo" ligado o link do relatório do mês que fechou.
 * Company.reportSentMonth guarda o mês já tratado, então roda de hora em hora
 * sem repetir. Só nos 7 primeiros dias: ligar o envio no dia 20 não dispara um
 * relatório velho, espera o próximo mês. Mês sem nada concluído não vai.
 */
async function handle(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && req.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const force = req.nextUrl.searchParams.get("force") === "1";
  const dia = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", day: "numeric" }).format(now));
  if (!force && (!inReminderWindow(now) || dia > 7)) {
    return NextResponse.json({ ok: true, skipped: "fora da janela" });
  }

  const mesAtual = mesAtualBR();
  const mes = mesAnterior(mesAtual);
  const clientes = await prisma.company.findMany({
    where: {
      reportSendGroup: true, reportToken: { not: null }, parentCompanyId: { not: null },
      OR: [{ reportSentMonth: null }, { reportSentMonth: { not: mesAtual } }],
    },
    select: { id: true },
    take: 200,
  });

  const out: Record<string, string> = {};
  for (const c of clientes) {
    const r = await enviarRelatorioNoGrupo(c.id, mes);
    out[c.id] = r.ok ? `enviado (${r.grupos})` : r.motivo;
    // Falha de envio tenta de novo na próxima hora; o resto (sem grupo, mês vazio) encerra o mês.
    if (r.ok || r.motivo !== "falhou") {
      await prisma.company.update({ where: { id: c.id }, data: { reportSentMonth: mesAtual } });
    }
  }
  return NextResponse.json({ ok: true, mes, clientes: clientes.length, resultado: out });
}

export async function GET(req: NextRequest)  { return handle(req); }
export async function POST(req: NextRequest) { return handle(req); }
