import { NextRequest, NextResponse } from "next/server";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import { parseMinutos } from "@/lib/work-estimates";

// Tempo médio estimado por tipo de trabalho da agência (relatório do cliente).
// PUT { kind: "TAG"|"SERVICE"|"CHAMADO", key, tempo } — tempo vazio apaga.

const KINDS = new Set(["TAG", "SERVICE", "CHAMADO"]);

export async function PUT(req: NextRequest) {
  const session = await getEffectiveSession();
  const user = session?.user as { role?: string; companyId?: string } | undefined;
  if (!user?.companyId || user.role === "CLIENT") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  const companyId = user.companyId;

  const body = await req.json().catch(() => ({}));
  const kind = String(body.kind ?? "");
  let key = String(body.key ?? "").trim();
  if (!KINDS.has(kind) || (!key && kind !== "CHAMADO")) return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
  if (kind === "TAG") key = key.toLowerCase().slice(0, 60);
  if (kind === "CHAMADO") key = "*";
  if (kind === "SERVICE") {
    const svc = await prisma.service.findFirst({ where: { id: key, companyId }, select: { id: true } });
    if (!svc) return NextResponse.json({ error: "Serviço não encontrado" }, { status: 404 });
  }

  const minutes = parseMinutos(body.tempo);
  const where = { companyId_kind_key: { companyId, kind, key } };
  if (!minutes) {
    await prisma.workTimeEstimate.deleteMany({ where: { companyId, kind, key } });
    return NextResponse.json({ ok: true, minutes: null });
  }
  if (minutes > 60 * 200) return NextResponse.json({ error: "Tempo alto demais" }, { status: 400 });
  await prisma.workTimeEstimate.upsert({ where, create: { companyId, kind, key, minutes }, update: { minutes } });
  return NextResponse.json({ ok: true, minutes });
}
