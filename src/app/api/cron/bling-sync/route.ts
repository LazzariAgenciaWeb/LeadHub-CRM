import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runBlingSync } from "@/lib/bling-sync";
import { syncBlingPanel } from "@/lib/bling-painel";

// GET /api/cron/bling-sync
//
// Chamado pelo loop do start.sh (a cada 30 min por padrão). Só sincroniza as
// conexões com o sync automático LIGADO (Configurações → Bling) — conectar
// não liga: o 1º uso é pela pré-visualização. Protegido por CRON_SECRET se a
// env existir (mesmo padrão dos outros crons).
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const bearer = req.headers.get("authorization");
    const legacy = req.headers.get("x-cron-secret");
    const ok = bearer === `Bearer ${secret}` || legacy === secret;
    if (!ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const integrations = await prisma.blingIntegration.findMany({
    // ERROR entra: uma falha passageira não pode desligar o espelho pra sempre.
    // EXPIRED/DISCONNECTED não: precisam de reconexão.
    where: { autoSync: true, status: { in: ["ACTIVE", "ERROR"] }, financeCutoff: { not: null } },
    select: { id: true, companyId: true },
  });

  const results: Array<{ companyId: string; ok: boolean; details?: any; error?: string }> = [];
  for (const integ of integrations) {
    try {
      const r = await runBlingSync(integ.companyId, "cron");
      results.push({
        companyId: integ.companyId,
        ok: true,
        details: { clientes: r.clientes, financeiro: r.financeiro, revisar: r.revisar.length },
      });
    } catch (e: any) {
      results.push({ companyId: integ.companyId, ok: false, error: e?.message ?? "erro" });
    }
    // Painel financeiro: cópia só de leitura, à parte do espelho — um falhar
    // não para o outro. O erro de cada lista fica gravado e aparece na tela.
    await syncBlingPanel(integ.companyId).catch((e) => console.error("[cron/bling-sync] painel:", e?.message ?? e));
  }

  return NextResponse.json({
    ranAt: new Date().toISOString(),
    total: integrations.length,
    success: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  });
}
