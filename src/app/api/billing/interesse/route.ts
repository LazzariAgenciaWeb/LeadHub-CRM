import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { recordPlansViewed } from "@/lib/plan-interest-server";

/** POST /api/billing/interesse — o cliente abriu "Conhecer os planos". */
export async function POST() {
  const session = await getServerSession(authOptions);
  const user = session?.user as { companyId?: string; role?: string; name?: string | null; email?: string | null } | undefined;
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  // SUPER_ADMIN olhando a conta do cliente não é interesse do cliente.
  if (user.companyId && user.role !== "SUPER_ADMIN") {
    await recordPlansViewed({ companyId: user.companyId, userName: user.name, userEmail: user.email });
  }
  return NextResponse.json({ ok: true });
}
