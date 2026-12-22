import { NextRequest, NextResponse } from "next/server";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { requestContext } from "@/lib/personal-assistant/context";
import { getProactivePrefs } from "@/lib/personal-assistant/suggestions";

/**
 * POST /api/assistente/notas/:id/contexto → pesquisa agora o contexto do item
 * ("Pesquisar agora" / "Pesquisar de novo"). Só leitura no sistema; grava o
 * bloco "O que encontrei" no próprio item.
 */
export const maxDuration = 120;

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!(await getProactivePrefs(auth.userId)).context) return NextResponse.json({ error: "Pesquisa de contexto desligada. Ligue em Meu Perfil → Sugestões e rotinas." }, { status: 403 });
  const r = await requestContext(auth.userId, id);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.error === "Item não encontrado." ? 404 : 409 });
  return NextResponse.json({ ok: true, seal: r.seal });
}
