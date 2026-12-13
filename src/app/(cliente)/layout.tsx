import { redirect } from "next/navigation";
import ClientShell from "@/components/ClientShell";
import ImpersonationBanner from "@/components/ImpersonationBanner";
import IconGradients from "@/components/IconGradients";
import { getEffectiveSession, isImpersonating } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { portalFinanceiroAtivo } from "@/lib/portal-flags";

// Área do cliente logado — casca limpa (sem menu da agência). Só empresas
// cliente (sub-company) entram aqui; agência/super-admin vão pro sistema normal.
export default async function ClienteLayout({ children }: { children: React.ReactNode }) {
  const session = await getEffectiveSession();
  if (!session) redirect("/login");

  const companyId = (session.user as any)?.companyId as string | undefined;
  const role = (session.user as any)?.role as string | undefined;
  if (!companyId || role === "SUPER_ADMIN") redirect("/dashboard");
  // Linha Página do Negócio não tem portal de serviços — a casa dele é o editor.
  if ((session.user as any)?.pageOnly) redirect("/pagina");

  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: {
      name: true, parentCompanyId: true, fullSystemAccess: true, parentCompany: { select: { name: true } },
      cpanelIntegration: { select: { clientCanManageEmail: true, clientCanUpload: true } },
    },
  });
  if (!company?.parentCompanyId) redirect("/dashboard");

  // Marketing no menu: sempre. Sem o relatório completo no plano, a página
  // /meu-espaco/marketing mostra a Página do Negócio (grátis) e o que dá pra
  // ativar — em vez de esconder o item.
  const showMarketing = true;
  const showFinanceiro = await portalFinanceiroAtivo(companyId);

  const impersonating = isImpersonating(session);
  const impersonatedCompany = (session as any)._impersonating;
  const banner =
    impersonating && impersonatedCompany ? (
      <ImpersonationBanner companyName={impersonatedCompany.companyName} actingAs={impersonatedCompany.actingAs ?? null} />
    ) : null;

  return (
    <>
      <IconGradients />
      <ClientShell clientName={company.name} agencyName={company.parentCompany?.name ?? "Portal"} banner={banner} fullSystemAccess={company.fullSystemAccess} showMarketing={showMarketing} showFinanceiro={showFinanceiro} showEmails={!!company.cpanelIntegration?.clientCanManageEmail || !!company.cpanelIntegration?.clientCanUpload}>
        {children}
      </ClientShell>
    </>
  );
}
