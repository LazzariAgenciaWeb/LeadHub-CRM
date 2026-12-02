import { prisma } from "@/lib/prisma";
import { resolveContactNames } from "@/lib/calendar-data";

/**
 * Quem está esperando BOLETO ou NOTA no WhatsApp do financeiro da agência
 * (pedido do Diego em 02/12/2026: a Kelly não olha essa instância toda hora).
 *
 * Instância do financeiro = a da empresa cujo nome/apelido tem "financ".
 * Conversa conta quando: não é grupo, não está finalizada, a última mensagem
 * é do cliente (ninguém respondeu ainda) e, nas mensagens dele desde a nossa
 * última resposta, aparece boleto / 2ª via / nota / NF / fatura.
 * Responder ou "Finalizar" na fila tira o item.
 */
export const PEDIDO_FINANCEIRO_RE = /\b(boletos?|2\s*[ªa]?\s*via|segunda\s+via|notas?(\s+fiscal|\s+fiscais)?|nfs?-?e?|nf|faturas?)\b/i;
const LOOKBACK_DAYS = 30;

export interface PedidoFinanceiro { conversationId: string; phone: string; name: string; what: "boleto" | "nota" | "boleto e nota"; snippet: string; at: Date | null }

export function classifyPedido(text: string): PedidoFinanceiro["what"] | null {
  if (!PEDIDO_FINANCEIRO_RE.test(text)) return null;
  const boleto = /\b(boletos?|2\s*[ªa]?\s*via|segunda\s+via|faturas?)\b/i.test(text);
  const nota = /\b(notas?(\s+fiscal|\s+fiscais)?|nfs?-?e?|nf)\b/i.test(text);
  return boleto && nota ? "boleto e nota" : nota ? "nota" : "boleto";
}

export async function pedidosFinanceiroWhatsapp(companyId: string, now = new Date()): Promise<PedidoFinanceiro[]> {
  const instances = await prisma.whatsappInstance.findMany({
    where: { companyId, OR: [{ label: { contains: "financ", mode: "insensitive" } }, { instanceName: { contains: "financ", mode: "insensitive" } }] },
    select: { id: true },
  });
  if (!instances.length) return [];
  const convs = await prisma.conversation.findMany({
    where: {
      companyId, instanceId: { in: instances.map((i) => i.id) }, isGroup: false,
      status: { not: "CLOSED" }, lastMessageDirection: "INBOUND",
      lastMessageAt: { gte: new Date(now.getTime() - LOOKBACK_DAYS * 86400_000) },
    },
    select: { id: true, phone: true, companyId: true, lastMessageAt: true },
    orderBy: { lastMessageAt: "asc" }, // quem espera há mais tempo primeiro
    take: 40,
  });
  if (!convs.length) return [];
  const recent = await Promise.all(convs.map((c) => prisma.message.findMany({
    where: { conversationId: c.id }, orderBy: { receivedAt: "desc" }, take: 10, select: { body: true, direction: true },
  })));
  const names = await resolveContactNames(convs.map((c) => ({ companyId: c.companyId, phone: c.phone })));
  const out: PedidoFinanceiro[] = [];
  convs.forEach((c, i) => {
    // Só o que o cliente mandou depois da nossa última resposta.
    const pending: string[] = [];
    for (const m of recent[i]) { if (m.direction !== "INBOUND") break; if (m.body) pending.push(m.body); }
    const text = pending.reverse().join(" \n ");
    const what = classifyPedido(text);
    if (!what) return;
    const hit = pending.find((b) => PEDIDO_FINANCEIRO_RE.test(b)) ?? text;
    out.push({ conversationId: c.id, phone: c.phone, name: names[`${c.companyId}|${c.phone}`] ?? c.phone, what, snippet: hit.replace(/\s+/g, " ").slice(0, 70), at: c.lastMessageAt });
  });
  return out;
}
