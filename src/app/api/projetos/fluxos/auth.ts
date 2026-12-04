import { NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { isClientPortalUser } from "@/lib/client-portal";

/**
 * Fluxos de status: qualquer pessoa da EQUIPE da agência configura (admin ou
 * atendente). Fica de fora só quem entra pelo portal do cliente (usuário de
 * sub-empresa) — cliente não mexe no processo interno da agência.
 */
export async function flowAdmin(): Promise<{ companyId: string } | { error: NextResponse }> {
  const session = await getEffectiveSession();
  const user = session?.user as { role?: string; companyId?: string } | undefined;
  if (!user) return { error: NextResponse.json({ error: "Não autorizado" }, { status: 401 }) };
  if (!user.companyId || (await isClientPortalUser(session))) {
    return { error: NextResponse.json({ error: "Sem permissão pra mexer nos fluxos." }, { status: 403 }) };
  }
  return { companyId: user.companyId };
}
