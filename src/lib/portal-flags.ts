import { prisma } from "@/lib/prisma";

/**
 * Chaves do portal do cliente (/meu-espaco).
 *
 * FINANCEIRO DO CLIENTE (boletos, notas e "Pago/Recebido em")
 *   Liga sozinho quando a agência do cliente tem o espelho do Bling ATIVO
 *   (Configurações → Bling → "Sincronizar automaticamente"). É o Bling que dá
 *   a baixa; sem ele a conta paga apareceria "em aberto"/"atrasada" pro
 *   cliente — por isso a página ficou desligada até aqui.
 *
 *   PORTAL_FINANCEIRO_FORCAR = true mostra pra todos mesmo sem o Bling (só se
 *   as baixas estiverem sendo feitas à mão no GoHub).
 *
 * Não afeta o Financeiro interno da agência (/financeiro) nem a aba de
 * cobranças dentro do cadastro do cliente.
 */
export const PORTAL_FINANCEIRO_FORCAR = false;

/** O cliente vê a página Financeiro? (menu, card da home e /meu-espaco/financeiro) */
export async function portalFinanceiroAtivo(clientCompanyId: string): Promise<boolean> {
  if (PORTAL_FINANCEIRO_FORCAR) return true;
  const company = await prisma.company.findUnique({
    where: { id: clientCompanyId },
    select: { parentCompanyId: true },
  });
  if (!company?.parentCompanyId) return false;
  const integ = await prisma.blingIntegration.findUnique({
    where: { companyId: company.parentCompanyId },
    select: { autoSync: true, status: true },
  });
  return !!integ?.autoSync && (integ.status === "ACTIVE" || integ.status === "ERROR");
}
