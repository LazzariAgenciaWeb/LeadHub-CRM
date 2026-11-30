import { getEffectiveSession } from "@/lib/effective-session";
import { redirect } from "next/navigation";
import { buildClientReport } from "@/lib/client-report";
import ClientReportView from "@/components/client-report/ClientReportView";

export const dynamic = "force-dynamic";

// Relatório do mês no portal logado. A montagem (tarefas por etapa, chamados e
// o que espera o cliente) mora em lib/client-report — a mesma do link público
// /relatorio/[token], pra as duas portas mostrarem exatamente o mesmo.
export default async function RelatoriosPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const session = await getEffectiveSession();
  const user = session?.user as { companyId?: string; role?: string } | undefined;
  if (!user?.companyId || user.role === "SUPER_ADMIN") redirect("/dashboard");

  const { mes } = await searchParams;
  const data = await buildClientReport(user.companyId, mes);
  if (!data) redirect("/meu-espaco");

  return (
    <div style={{ padding: "24px 16px 60px", maxWidth: 900, margin: "0 auto" }}>
      <ClientReportView data={data} mesHref="/meu-espaco/relatorios" />
    </div>
  );
}
