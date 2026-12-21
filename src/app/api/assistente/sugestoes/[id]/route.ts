import { NextRequest, NextResponse } from "next/server";
import { requireAssistantUser } from "@/lib/personal-assistant/session";
import { approveSuggestion, dismissSuggestion } from "@/lib/personal-assistant/suggestions";

/** POST { action: "approve" | "dismiss" } — resolve uma sugestão do assistente. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAssistantUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  let body: { action?: unknown } | null;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "JSON inválido" }, { status: 400 }); }
  if (body?.action !== "approve" && body?.action !== "dismiss") return NextResponse.json({ error: "Ação inválida" }, { status: 400 });
  const r = body.action === "approve" ? await approveSuggestion(auth.userId, id, "APP") : await dismissSuggestion(auth.userId, id);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json(r);
}
