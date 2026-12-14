import { redirect } from "next/navigation";
import { getEffectiveSession } from "@/lib/effective-session";
import { isClientPortalUser } from "@/lib/client-portal";
import { prisma } from "@/lib/prisma";
import { can } from "@/lib/permissions";
import { lerStatus, type PainelKind } from "@/lib/bling-painel";
import { atrasadosPorContato, fimDoMes, resumo, semanas, type PainelTitulo } from "@/lib/bling-painel-calc";
import PainelFinanceiro, { type PainelData } from "./PainelFinanceiro";
import { diaBR } from "../lib";

export const dynamic = "force-dynamic";

/**
 * Painel — o que tem a receber e a pagar no Bling, agora. Retrato da cópia em
 * BlingTitulo (src/lib/bling-painel.ts); nada aqui altera cobrança.
 *
 * Contas a pagar inclui salário e 13º: só administrador recebe esses dados. O
 * corte é aqui no servidor — esconder na tela não basta.
 */
export default async function PainelPage() {
  const session = await getEffectiveSession();
  if (!session) redirect("/login");
  if (await isClientPortalUser(session)) redirect("/meu-espaco");

  const role = (session.user as any)?.role as string;
  const isAdmin = role === "SUPER_ADMIN" || role === "ADMIN";
  if (!isAdmin && !can(session, "canViewFinanceiro")) redirect("/dashboard");

  // Sem agência na sessão (visão global) não há conexão do Bling pra mostrar.
  const companyId = (session.user as any)?.companyId as string | undefined;
  const integ = companyId
    ? await prisma.blingIntegration.findUnique({ where: { companyId }, select: { panelStatus: true } })
    : null;

  const ler = async (kind: PainelKind): Promise<PainelTitulo[]> =>
    (
      await prisma.blingTitulo.findMany({
        where: { companyId: companyId!, kind },
        orderBy: [{ dueDate: "asc" }, { openCents: "desc" }],
        select: { blingId: true, contactName: true, description: true, openCents: true, dueDate: true },
      })
    ).map((t) => ({
      blingId: t.blingId,
      contato: t.contactName ?? "Sem nome no Bling",
      descricao: t.description,
      openCents: t.openCents,
      dia: diaBR(t.dueDate),
    }));

  const status = lerStatus(integ?.panelStatus);
  // Lista nunca lida fica nula: "R$ 0" diria que não deve nada.
  const receber = integ && status.RECEBER.at ? await ler("RECEBER") : null;
  const pagar = isAdmin && integ && status.PAGAR.at ? await ler("PAGAR") : null;

  const hoje = diaBR(new Date());
  const data: PainelData = {
    conectado: !!integ,
    podeAtualizar: isAdmin && !!companyId,
    vePagar: isAdmin,
    hoje,
    fimDoMes: fimDoMes(hoje),
    receber: { ...status.RECEBER, resumo: receber && resumo(receber, hoje) },
    pagar: isAdmin ? { ...status.PAGAR, resumo: pagar && resumo(pagar, hoje) } : null,
    semanas: receber ? semanas(receber, pagar, hoje) : [],
    atrasados: receber ? atrasadosPorContato(receber, hoje) : [],
    aPagar: pagar ?? [],
  };

  return <PainelFinanceiro data={data} />;
}
