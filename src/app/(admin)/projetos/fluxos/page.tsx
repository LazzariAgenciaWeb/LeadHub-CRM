import Link from "next/link";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import SuperAdminCompanyGate from "@/components/SuperAdminCompanyGate";
import { isClientPortalUser } from "@/lib/client-portal";
import { readFlow } from "@/lib/task-flow-shared";
import { FLOW_SELECT } from "@/lib/task-flow";
import FluxosEditor from "./FluxosEditor";

export const dynamic = "force-dynamic";

// Fluxos de status das tarefas (ex.: mídias: Planejamento → Criação de arte →
// … → Publicada). Cada serviço escolhe o seu; a etapa herda e pode trocar.
export default async function FluxosPage() {
  const session = await getEffectiveSession();
  if (!session) return null;
  const user = session.user as { role?: string; companyId?: string };
  if (user.role === "SUPER_ADMIN") return <SuperAdminCompanyGate title="Fluxos de status" />;
  // Toda a equipe da agência configura; cliente do portal não.
  if (!user.companyId || (await isClientPortalUser(session))) {
    return <div className="p-6 text-slate-400 text-sm">Sem acesso aos fluxos de status.</div>;
  }
  const companyId = user.companyId;

  const [flows, servicos, projetos] = await Promise.all([
    prisma.taskFlow.findMany({ where: { companyId }, orderBy: { createdAt: "asc" }, select: FLOW_SELECT }),
    prisma.service.findMany({
      where: { companyId }, orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, isActive: true, taskFlowId: true, adjustDaysPerPiece: true, _count: { select: { projectSteps: true } } },
    }),
    prisma.setorClickupList.findMany({
      where:   { setor: { companyId }, clickupListId: { not: null } },
      orderBy: { name: "asc" },
      select:  { id: true, name: true, clientCompany: { select: { name: true } } },
      take:    300,
    }),
  ]);

  return (
    <div className="p-6 max-w-4xl">
      <Link href="/projetos" className="text-slate-500 hover:text-slate-300 text-xs">← Projetos</Link>
      <h1 className="text-white font-bold text-xl mt-2">Fluxos de status</h1>
      <p className="text-slate-400 text-sm mt-1 mb-6">
        Os passos que a tarefa percorre em cada tipo de serviço — ex.: em mídias, <i>Criação de arte → Revisão interna → Aguardando aprovação → Agendada → Publicada</i>.
        Cada passo pertence a uma <b className="text-slate-200">fase</b> (A fazer, Em produção, Com o cliente, Concluída): é a fase que o cliente,
        o link de aprovação e os relatórios enxergam. Ligue o fluxo ao <b className="text-slate-200">serviço</b> e toda etapa desse serviço já nasce com ele
        (dá pra trocar numa etapa específica, no projeto). Com o mesmo nome do status do ClickUp, a mudança vai e volta de lá.
      </p>
      <FluxosEditor
        initialFlows={flows.map(readFlow)}
        servicos={servicos.map((s) => ({ id: s.id, name: s.name, isActive: s.isActive, flowId: s.taskFlowId, etapas: s._count.projectSteps, adjustDays: s.adjustDaysPerPiece }))}
        projetos={projetos.map((p) => ({ id: p.id, name: p.clientCompany?.name ? `${p.clientCompany.name} · ${p.name}` : p.name }))}
      />
    </div>
  );
}
