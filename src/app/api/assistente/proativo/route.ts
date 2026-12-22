import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { getProactivePrefs, setProactivePrefs } from "@/lib/personal-assistant/suggestions";

/**
 * Preferências do proativo (Meu Perfil).
 * GET → { prefs, canContext }  ·  PUT { suggestions?, learn?, context?, autoResolve? }
 *
 * `context` (pesquisa de contexto do bloquinho) está em teste: só gestor da
 * empresa liga — e precisa ter empresa, porque a pesquisa roda no escopo dela.
 */
async function canUseContext(userId: string): Promise<boolean> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, companyId: true } });
  return !!u?.companyId && (u.role === "ADMIN" || u.role === "SUPER_ADMIN");
}

export async function GET() {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  return NextResponse.json({ prefs: await getProactivePrefs(auth.userId), canContext: await canUseContext(auth.userId) });
}

export async function PUT(req: NextRequest) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  const canContext = await canUseContext(auth.userId);
  const patch = body && typeof body === "object" ? { ...(body as Record<string, unknown>) } : {};
  if (!canContext) { delete patch.context; delete patch.autoResolve; }
  return NextResponse.json({ prefs: await setProactivePrefs(auth.userId, patch), canContext });
}
