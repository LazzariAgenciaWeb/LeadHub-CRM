import Link from "next/link";
import { getEffectiveSession } from "@/lib/effective-session";
import { prisma } from "@/lib/prisma";
import SuperAdminCompanyGate from "@/components/SuperAdminCompanyGate";
import TempoEstimadoEditor, { type Linha } from "./TempoEstimadoEditor";

export const dynamic = "force-dynamic";

// Tempo médio por tipo de trabalho — alimenta o "≈ Xh de trabalho" do
// relatório mensal do cliente. Estimativa, não apontamento de horas.
export default async function TempoEstimadoPage() {
  const session = await getEffectiveSession();
  if (!session) return null;
  const user = session.user as { role?: string; companyId?: string };
  if (user.role === "SUPER_ADMIN") return <SuperAdminCompanyGate title="Tempo estimado" />;
  if (!user.companyId || user.role === "CLIENT") return null;
  const companyId = user.companyId;

  const [servicos, tarefasComTag, estimativas] = await Promise.all([
    prisma.service.findMany({ where: { companyId }, orderBy: [{ order: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
    prisma.projectTask.findMany({
      where: { project: { setor: { companyId } }, NOT: { tags: { isEmpty: true } } },
      select: { tags: true }, orderBy: { updatedAt: "desc" }, take: 3000,
    }),
    prisma.workTimeEstimate.findMany({ where: { companyId } }),
  ]);

  const min = (kind: string, key: string) => estimativas.find((e) => e.kind === kind && e.key === key)?.minutes ?? null;

  // Etiquetas usadas, com quantas tarefas cada uma tem (as mais usadas primeiro).
  const contagem = new Map<string, { nome: string; n: number }>();
  for (const t of tarefasComTag) for (const tag of t.tags) {
    const k = tag.trim().toLowerCase();
    if (!k) continue;
    const c = contagem.get(k) ?? { nome: tag.trim(), n: 0 };
    c.n++;
    contagem.set(k, c);
  }
  // Etiqueta com tempo salvo que não está mais em uso continua aparecendo.
  for (const e of estimativas) if (e.kind === "TAG" && !contagem.has(e.key)) contagem.set(e.key, { nome: e.key, n: 0 });

  const tags: Linha[] = [...contagem].sort((a, b) => b[1].n - a[1].n || a[1].nome.localeCompare(b[1].nome))
    .map(([k, c]) => ({ kind: "TAG", key: k, nome: c.nome, info: c.n ? `${c.n} tarefa${c.n === 1 ? "" : "s"}` : "sem uso", minutes: min("TAG", k) }));
  const svcs: Linha[] = servicos.map((s) => ({ kind: "SERVICE", key: s.id, nome: s.name, info: "", minutes: min("SERVICE", s.id) }));
  const chamado: Linha = { kind: "CHAMADO", key: "*", nome: "Cada chamado resolvido", info: "", minutes: min("CHAMADO", "*") };

  return (
    <div className="p-6 max-w-3xl">
      <Link href="/projetos" className="text-slate-500 hover:text-slate-300 text-xs">← Projetos</Link>
      <h1 className="text-white font-bold text-xl mt-2">Tempo estimado por tipo de trabalho</h1>
      <p className="text-slate-400 text-sm mt-1 mb-6">
        O relatório do mês mostra ao cliente <b className="text-slate-200">≈ quanto tempo de trabalho</b> teve o que ficou pronto.
        Não é controle de horas: é a média de cada tipo de entrega. Em cada tarefa vale, nesta ordem,
        o tempo da própria tarefa, depois o <b className="text-slate-200">maior tempo entre as etiquetas</b> dela e por último o do <b className="text-slate-200">serviço</b> da etapa.
        Escreva como fala: <code className="text-slate-300">2h</code>, <code className="text-slate-300">1h30</code>, <code className="text-slate-300">45min</code>.
      </p>
      <TempoEstimadoEditor tags={tags} servicos={svcs} chamado={chamado} />
    </div>
  );
}
