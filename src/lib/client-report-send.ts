// Envio do relatório mensal no grupo de WhatsApp do cliente.
//
// O grupo é o mesmo das aprovações de peça: approvalGroupJid dos projetos do
// cliente (se ele tem mais de um projeto com grupos diferentes, vai em cada
// grupo uma vez). A instância que fala é a que já está no grupo.

import { prisma } from "@/lib/prisma";
import { appBaseUrl, resolveGroupInstanceId } from "@/lib/approval";
import { deliverScheduledMessage } from "@/lib/scheduled-send";
import { buildClientReport, type ClientReport } from "@/lib/client-report";
import { formatMinutos } from "@/lib/work-time-format";

export async function gruposDoCliente(clientCompanyId: string): Promise<string[]> {
  const projetos = await prisma.setorClickupList.findMany({
    where:  { clientCompanyId, status: { not: "CANCELADO" }, approvalGroupJid: { not: null } },
    select: { approvalGroupJid: true },
  });
  return [...new Set(projetos.map((p) => p.approvalGroupJid!).filter(Boolean))];
}

/** "2026-11" → "2026-10". */
export function mesAnterior(mes: string): string {
  const [a, m] = mes.split("-").map(Number);
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`;
}

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

export function textoRelatorio(r: ClientReport, url: string): string {
  const { resumo } = r;
  const total = resumo.feitas + resumo.chamadosResolvidos;
  const linhas = [
    `📊 *Relatório de ${r.mesNome} · ${r.cliente}*`,
    ``,
    `Em ${r.mesNome}, cuidamos de *${plural(total, "coisa", "coisas")}* para o seu negócio:`,
    resumo.feitas ? `✅ ${plural(resumo.feitas, "entrega feita", "entregas feitas")}` : null,
    resumo.chamadosResolvidos ? `🛠️ ${plural(resumo.chamadosResolvidos, "pedido resolvido", "pedidos resolvidos")}` : null,
    resumo.minutos > 0 ? `⏱️ ≈ ${formatMinutos(resumo.minutos)} de trabalho` : null,
    r.esperando.length ? `⏳ ${plural(r.esperando.length, "coisa está", "coisas estão")} esperando você` : null,
    ``,
    `Veja tudo, etapa por etapa 👇`,
    url,
  ];
  return linhas.filter((l) => l !== null).join("\n");
}

export type EnvioResultado =
  | { ok: true; grupos: number }
  | { ok: false; motivo: "sem-link" | "sem-grupo" | "vazio" | "falhou" | "nao-encontrado" };

/** Manda o relatório do `mes` em cada grupo do cliente. Não marca o mês como enviado. */
export async function enviarRelatorioNoGrupo(clientCompanyId: string, mes: string): Promise<EnvioResultado> {
  const company = await prisma.company.findUnique({
    where: { id: clientCompanyId },
    select: { reportToken: true, parentCompanyId: true },
  });
  if (!company?.parentCompanyId) return { ok: false, motivo: "nao-encontrado" };
  if (!company.reportToken) return { ok: false, motivo: "sem-link" };
  const grupos = await gruposDoCliente(clientCompanyId);
  if (grupos.length === 0) return { ok: false, motivo: "sem-grupo" };

  const r = await buildClientReport(clientCompanyId, mes);
  if (!r) return { ok: false, motivo: "nao-encontrado" };
  if (r.resumo.feitas + r.resumo.chamadosResolvidos === 0) return { ok: false, motivo: "vazio" };

  const url = `${appBaseUrl()}/relatorio/${company.reportToken}?mes=${mes}`;
  const body = textoRelatorio(r, url);
  let enviados = 0;
  for (const jid of grupos) {
    const instanceId = await resolveGroupInstanceId(company.parentCompanyId, jid);
    if (!instanceId) continue;
    const msg = await prisma.scheduledMessage.create({
      data: {
        companyId: company.parentCompanyId, instanceId, phone: jid, body, sendAt: new Date(),
        kind: "client_report", meta: { clientCompanyId, mes },
      },
    });
    if ((await deliverScheduledMessage(msg.id)) === "sent") enviados++;
  }
  return enviados ? { ok: true, grupos: enviados } : { ok: false, motivo: "falhou" };
}

export const MOTIVO_TXT: Record<Exclude<EnvioResultado, { ok: true }>["motivo"], string> = {
  "sem-link":       "Gere o link do relatório primeiro.",
  "sem-grupo":      "Nenhum projeto deste cliente tem grupo de WhatsApp ligado (o mesmo das aprovações).",
  "vazio":          "Nada concluído nesse mês: não há o que mandar.",
  "falhou":         "O WhatsApp não enviou. Veja se a instância está conectada.",
  "nao-encontrado": "Cliente não encontrado.",
};
