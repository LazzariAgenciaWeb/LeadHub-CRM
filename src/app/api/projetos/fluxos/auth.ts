import { NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";

/** Fluxos de status são configuração da agência: só ADMIN (ou super admin vendo como a empresa). */
export async function flowAdmin(): Promise<{ companyId: string } | { error: NextResponse }> {
  const session = await getEffectiveSession();
  const user = session?.user as { role?: string; companyId?: string } | undefined;
  if (!user) return { error: NextResponse.json({ error: "Não autorizado" }, { status: 401 }) };
  if (!user.companyId || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) {
    return { error: NextResponse.json({ error: "Só o administrador da empresa mexe nos fluxos." }, { status: 403 }) };
  }
  return { companyId: user.companyId };
}
