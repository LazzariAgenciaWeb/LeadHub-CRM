import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { isPersonColor } from "@/lib/person-color";

// PATCH /api/users/[id]/color — cor da bolinha da pessoa.
// Body: { color: chave da paleta | null } (null = automática)
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const me = session.user as { role?: string; companyId?: string | null; permissions?: { canManageUsers?: boolean } };
  if (me.role !== "SUPER_ADMIN" && me.role !== "ADMIN" && !me.permissions?.canManageUsers) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  const { id } = await params;
  const target = await prisma.user.findUnique({ where: { id }, select: { companyId: true } });
  if (!target || (me.role !== "SUPER_ADMIN" && (!me.companyId || target.companyId !== me.companyId))) {
    return NextResponse.json({ error: "Usuário não encontrado" }, { status: 404 });
  }

  const body = await req.json().catch(() => null);
  const color = body?.color;
  if (color !== null && !isPersonColor(color)) {
    return NextResponse.json({ error: "Cor inválida" }, { status: 400 });
  }

  await prisma.user.update({ where: { id }, data: { avatarColor: color } });
  return NextResponse.json({ ok: true });
}
