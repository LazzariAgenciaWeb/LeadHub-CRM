import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";

// Link público do relatório mensal do cliente (/relatorio/[reportToken]).
// POST gera (idempotente: se já existe, devolve o mesmo); DELETE revoga.
// Só a equipe da agência dona do cliente (ou o SUPER_ADMIN) mexe nele.

async function autorizar(id: string) {
  const session = await getEffectiveSession();
  const user = session?.user as { role?: string; companyId?: string } | undefined;
  if (!user) return { erro: NextResponse.json({ error: "Não autorizado" }, { status: 401 }) };
  const company = await prisma.company.findUnique({ where: { id }, select: { id: true, parentCompanyId: true, reportToken: true } });
  if (!company?.parentCompanyId) return { erro: NextResponse.json({ error: "Cliente não encontrado" }, { status: 404 }) };
  const daAgencia = company.parentCompanyId === user.companyId && user.role !== "CLIENT";
  if (user.role !== "SUPER_ADMIN" && !daAgencia) return { erro: NextResponse.json({ error: "Sem permissão" }, { status: 403 }) };
  return { company };
}

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await autorizar(id);
  if (r.erro) return r.erro;
  let token = r.company.reportToken;
  if (!token) {
    token = randomBytes(18).toString("base64url"); // ~24 chars, inguessável
    await prisma.company.update({ where: { id }, data: { reportToken: token } });
  }
  return NextResponse.json({ reportToken: token });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await autorizar(id);
  if (r.erro) return r.erro;
  await prisma.company.update({ where: { id }, data: { reportToken: null } });
  return NextResponse.json({ ok: true });
}

// PATCH { sendGroup: boolean } — liga/desliga o envio automático no grupo (1º dia útil do mês).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await autorizar(id);
  if (r.erro) return r.erro;
  const body = await req.json().catch(() => ({}));
  if (typeof body.sendGroup !== "boolean") return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
  await prisma.company.update({ where: { id }, data: { reportSendGroup: body.sendGroup } });
  return NextResponse.json({ ok: true, sendGroup: body.sendGroup });
}
