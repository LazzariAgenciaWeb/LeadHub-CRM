import { NextRequest } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";

/**
 * Resolve a empresa dona da conexão Bling numa rota de /api/integrations/bling.
 * Só ADMIN/SUPER_ADMIN. SUPER_ADMIN alveja a empresa via ?companyId=; ADMIN
 * usa sempre a própria (ignora o que vier na URL).
 */
export async function resolveBlingCompany(
  req: NextRequest
): Promise<{ ok: true; companyId: string; userName: string | null } | { ok: false; status: number; error: string }> {
  const session = await getEffectiveSession();
  if (!session) return { ok: false, status: 401, error: "Não autorizado" };
  const role = (session.user as any)?.role as string;
  if (role !== "SUPER_ADMIN" && role !== "ADMIN") return { ok: false, status: 403, error: "Sem permissão" };
  const sessionCompanyId = (session.user as any)?.companyId as string | undefined;
  const queryCompanyId = new URL(req.url).searchParams.get("companyId") || undefined;
  const companyId = role === "SUPER_ADMIN" ? queryCompanyId : sessionCompanyId;
  if (!companyId) return { ok: false, status: 400, error: "Selecione a empresa (a AZZ)." };
  const userName = ((session.user as any)?.name ?? (session.user as any)?.email ?? null) as string | null;
  return { ok: true, companyId, userName };
}
