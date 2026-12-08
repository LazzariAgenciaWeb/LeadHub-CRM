import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { REFRESH_TOKEN_DAYS } from "@/lib/personal-assistant/oauth";

/**
 * Acessos ao MCP do GoHub (Configurações → Assistente pessoal).
 *
 * Dois tipos de acesso, cada um bloqueável sozinho:
 *  - Chaves: texto que se cola no app (Claude Code, MUSE…). A "Chave principal"
 *    é a antiga, guardada em User.mcpTokenHash; as demais ficam em McpAccessKey
 *    com nome. Criar uma chave nova NUNCA mexe nas outras.
 *  - Apps autorizados: quem entrou pelo botão "Autorizar" (OAuth, ex.: claude.ai).
 *
 *   GET                 → { mcpUrl, keys, apps }
 *   POST { name }       → cria chave nova; devolve o texto puro UMA única vez
 *   DELETE ?key=<id>    → bloqueia a chave (id "principal" = a antiga)
 *   DELETE ?app=<id>    → bloqueia o app autorizado (some até autorizar de novo)
 */
const PRINCIPAL = "principal";

function baseUrl() {
  return (process.env.NEXT_PUBLIC_BASE_URL ?? process.env.NEXTAUTH_URL ?? "").replace(/\/$/, "");
}

export async function GET() {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const userId = auth.userId;

  const [u, keys, oauth] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { mcpTokenHash: true, mcpTokenCreatedAt: true, mcpTokenLastUsedAt: true } }),
    prisma.mcpAccessKey.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, createdAt: true, lastUsedAt: true } }),
    prisma.mcpOAuthToken.findMany({
      // refresh rotativo: cada renovação apaga a linha e cria outra, então a
      // linha viva mais recente de cada app é o acesso dele.
      where: { userId, createdAt: { gt: new Date(Date.now() - REFRESH_TOKEN_DAYS * 86400_000) } },
      orderBy: { createdAt: "desc" },
      select: { clientId: true, createdAt: true, lastUsedAt: true, client: { select: { name: true, createdAt: true } } },
    }),
  ]);

  const list = [
    ...(u?.mcpTokenHash
      ? [{ id: PRINCIPAL, name: "Chave principal", createdAt: u.mcpTokenCreatedAt, lastUsedAt: u.mcpTokenLastUsedAt }]
      : []),
    ...keys,
  ];

  const apps = new Map<string, { id: string; name: string; authorizedAt: Date; lastUsedAt: Date | null }>();
  for (const t of oauth) {
    const cur = apps.get(t.clientId);
    if (!cur) {
      apps.set(t.clientId, { id: t.clientId, name: t.client.name ?? "App sem nome", authorizedAt: t.client.createdAt, lastUsedAt: t.lastUsedAt });
    } else if (t.lastUsedAt && (!cur.lastUsedAt || t.lastUsedAt > cur.lastUsedAt)) {
      cur.lastUsedAt = t.lastUsedAt;
    }
  }

  return NextResponse.json({ mcpUrl: `${baseUrl()}/api/mcp`, keys: list, apps: [...apps.values()] });
}

export async function POST(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const body = await req.json().catch(() => ({}));
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return NextResponse.json({ error: "Dê um nome pra chave (ex.: MUSE)" }, { status: 400 });

  const raw = `gohub_${crypto.randomBytes(32).toString("base64url")}`;
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  const key = await prisma.mcpAccessKey.create({
    data: { userId: auth.userId, name, tokenHash: hash },
    select: { id: true, name: true, createdAt: true, lastUsedAt: true },
  });
  return NextResponse.json({ token: raw, mcpUrl: `${baseUrl()}/api/mcp`, key });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const keyId = req.nextUrl.searchParams.get("key");
  const appId = req.nextUrl.searchParams.get("app");

  if (keyId === PRINCIPAL) {
    await prisma.user.update({ where: { id: auth.userId }, data: { mcpTokenHash: null, mcpTokenCreatedAt: null, mcpTokenLastUsedAt: null } });
  } else if (keyId) {
    await prisma.mcpAccessKey.deleteMany({ where: { id: keyId, userId: auth.userId } });
  } else if (appId) {
    await prisma.mcpOAuthToken.deleteMany({ where: { clientId: appId, userId: auth.userId } });
    await prisma.mcpOAuthCode.deleteMany({ where: { clientId: appId, userId: auth.userId } });
  } else {
    return NextResponse.json({ error: "Informe a chave ou o app" }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
