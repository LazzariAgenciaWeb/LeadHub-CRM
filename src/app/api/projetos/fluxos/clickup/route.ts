import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { flowAdmin } from "../auth";
import { getClickupSettings } from "@/lib/clickup";
import { fetchClickupListStatuses } from "@/lib/task-flow";
import { flowFromClickup } from "@/lib/task-flow-shared";

// GET /api/projetos/fluxos/clickup?projectId=… → status da lista do ClickUp
// desse projeto, já convertidos em fluxo (fase chutada, dá pra ajustar).
export async function GET(req: NextRequest) {
  const a = await flowAdmin();
  if ("error" in a) return a.error;
  const projectId = req.nextUrl.searchParams.get("projectId") ?? "";
  const project = await prisma.setorClickupList.findFirst({
    where:  { id: projectId, setor: { companyId: a.companyId } },
    select: { name: true, clickupListId: true },
  });
  if (!project?.clickupListId) return NextResponse.json({ error: "Esse projeto não está ligado a uma lista do ClickUp." }, { status: 400 });
  const settings = await getClickupSettings(a.companyId);
  if (!settings?.apiToken) return NextResponse.json({ error: "ClickUp não configurado nesta empresa." }, { status: 503 });
  const list = await fetchClickupListStatuses(settings.apiToken, project.clickupListId);
  if (!list?.length) return NextResponse.json({ error: "Não consegui ler os status dessa lista no ClickUp." }, { status: 502 });
  return NextResponse.json({ name: project.name, statuses: flowFromClickup(list) });
}
