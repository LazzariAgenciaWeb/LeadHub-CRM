import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { buildClientReport } from "@/lib/client-report";
import ClientReportView from "@/components/client-report/ClientReportView";
import { SHELL_CSS, BrandBar, brandVars } from "@/components/ClientePublicShell";

export const dynamic = "force-dynamic";

// Relatório do mês por link público (sem login), um por cliente: Company.reportToken,
// gerado no admin da empresa. Revogar é zerar o token. Mesma montagem do portal.
export const metadata: Metadata = { title: "Relatório do mês", robots: { index: false, follow: false } };

export default async function RelatorioPublicoPage({
  params, searchParams,
}: { params: Promise<{ token: string }>; searchParams: Promise<{ mes?: string }> }) {
  const { token } = await params;
  const { mes } = await searchParams;

  const company = token.length >= 16
    ? await prisma.company.findUnique({ where: { reportToken: token }, select: { id: true } })
    : null;
  const data = company ? await buildClientReport(company.id, mes) : null;

  if (!data) {
    return (
      <div style={{ minHeight: "100vh", background: "#06070C", color: "#727A8C", display: "grid", placeItems: "center", fontFamily: "system-ui,sans-serif", fontSize: 14 }}>
        Link inválido ou expirado.
      </div>
    );
  }

  return (
    <div className="ap" style={brandVars(data.agencia.color)}>
      <style>{SHELL_CSS + ".apw.rl{max-width:900px;padding-bottom:60px}"}</style>
      <div className="apw rl">
        <BrandBar brand={data.agencia} label="Relatório do mês" />
        <ClientReportView data={data} mesHref={`/relatorio/${token}`} />
        <p className="made">{data.agencia.name}</p>
      </div>
    </div>
  );
}
