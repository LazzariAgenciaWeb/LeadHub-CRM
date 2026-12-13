import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";

/**
 * POST /api/companies/portal-access   Body: { dryRun?: boolean, companyIds?: string[] }
 *
 * Cria, em lote e SEM mandar e-mail, o login do portal de cada cliente da
 * agência usando o e-mail do cadastro (Company.email). Ninguém recebe nada:
 * quando o cliente pedir boleto ou nota, a equipe orienta a entrar no GoHub
 * com esse e-mail e usar "Esqueci minha senha". A senha gerada aqui é
 * aleatória e ninguém conhece — o primeiro acesso é sempre pelo reset.
 *
 * Pula (e lista o porquê):
 *   - cliente sem e-mail no cadastro;
 *   - cliente que já tem login (qualquer usuário ligado a ele);
 *   - e-mail que já é login de outra empresa;
 *   - e-mail repetido em mais de um cliente (o login só enxerga uma empresa —
 *     alguém precisa decidir qual).
 *
 * dryRun = true devolve o mesmo relatório sem criar nada.
 * Só ADMIN da agência ou SUPER_ADMIN (com ?companyId= da agência).
 */
export async function POST(req: NextRequest) {
  const session = await getEffectiveSession();
  if (!session) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const role = (session.user as any)?.role as string;
  if (role !== "SUPER_ADMIN" && role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  const agencyId =
    role === "SUPER_ADMIN"
      ? new URL(req.url).searchParams.get("companyId") || ((session.user as any)?.companyId as string | undefined)
      : ((session.user as any)?.companyId as string | undefined);
  if (!agencyId) return NextResponse.json({ error: "Selecione a agência (?companyId=)." }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const dryRun = body.dryRun !== false; // padrão: só simula
  const onlyIds: string[] | null = Array.isArray(body.companyIds) && body.companyIds.length ? body.companyIds.map(String) : null;

  const clients = await prisma.company.findMany({
    where: { parentCompanyId: agencyId, ...(onlyIds ? { id: { in: onlyIds } } : {}) },
    select: { id: true, name: true, tradeName: true, email: true, users: { select: { email: true } } },
    orderBy: { name: "asc" },
  });
  const label = (c: { name: string; tradeName: string | null }) => c.tradeName || c.name;
  const validEmail = (e: string) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(e);

  const semEmail: string[] = [];
  const emailInvalido: { cliente: string; email: string }[] = [];
  const jaTemAcesso: { cliente: string; logins: string[] }[] = [];
  const candidatos: { id: string; cliente: string; email: string }[] = [];
  for (const c of clients) {
    if (c.users.length) {
      jaTemAcesso.push({ cliente: label(c), logins: c.users.map((u) => u.email) });
      continue;
    }
    const email = (c.email ?? "").trim().toLowerCase();
    if (!email) { semEmail.push(label(c)); continue; }
    if (!validEmail(email)) { emailInvalido.push({ cliente: label(c), email: c.email! }); continue; }
    candidatos.push({ id: c.id, cliente: label(c), email });
  }

  // E-mail em mais de um cliente: não cria pra nenhum (decisão humana).
  const byEmail = new Map<string, typeof candidatos>();
  for (const c of candidatos) byEmail.set(c.email, [...(byEmail.get(c.email) ?? []), c]);
  const emailCompartilhado = [...byEmail.entries()]
    .filter(([, l]) => l.length > 1)
    .map(([email, l]) => ({ email, clientes: l.map((x) => x.cliente) }));
  const shared = new Set(emailCompartilhado.map((x) => x.email));

  const emailEmUso: { cliente: string; email: string; loginDe: string }[] = [];
  const criar: typeof candidatos = [];
  for (const c of candidatos) {
    if (shared.has(c.email)) continue;
    const other = await prisma.user.findFirst({
      where: { email: { equals: c.email, mode: "insensitive" } },
      select: { company: { select: { name: true, tradeName: true } }, role: true },
    });
    if (other) {
      emailEmUso.push({ cliente: c.cliente, email: c.email, loginDe: other.company ? label(other.company) : other.role });
      continue;
    }
    criar.push(c);
  }

  const criados: { cliente: string; email: string }[] = [];
  const erros: string[] = [];
  if (!dryRun) {
    for (const c of criar) {
      try {
        const hash = await bcrypt.hash(randomBytes(24).toString("base64url"), 10);
        await prisma.user.create({
          data: { name: c.cliente, email: c.email, password: hash, role: "CLIENT", companyId: c.id },
        });
        criados.push({ cliente: c.cliente, email: c.email });
      } catch (e: any) {
        erros.push(`${c.cliente} (${c.email}): ${e?.message?.slice(0, 160) ?? "erro"}`);
      }
    }
  }

  return NextResponse.json({
    ok: true,
    dryRun,
    resumo: {
      clientes: clients.length,
      [dryRun ? "seriamCriados" : "criados"]: dryRun ? criar.length : criados.length,
      jaTemAcesso: jaTemAcesso.length,
      semEmail: semEmail.length,
      emailCompartilhado: emailCompartilhado.length,
      emailEmUso: emailEmUso.length,
      emailInvalido: emailInvalido.length,
      erros: erros.length,
    },
    [dryRun ? "seriamCriados" : "criados"]: dryRun ? criar.map(({ cliente, email }) => ({ cliente, email })) : criados,
    jaTemAcesso,
    semEmail,
    emailCompartilhado,
    emailEmUso,
    emailInvalido,
    erros,
  });
}
