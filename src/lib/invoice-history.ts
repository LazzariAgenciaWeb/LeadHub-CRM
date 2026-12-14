/**
 * Linha do tempo de uma fatura — a MESMA no portal do cliente e no cadastro:
 * aberta → nota emitida → enviada pra quem → paga. Função pura (a tela do
 * cadastro usa no navegador).
 *
 * Só entra o que se sabe de verdade: cobrança importada sem data de emissão
 * não ganha "Aberta em" com a data da importação.
 */

/** Ações do FinanceLog que viram linha do histórico. */
export const HISTORY_LOG_ACTIONS = ["ENVIADO"] as const;

export interface HistoryLog {
  action: string;
  createdAt: Date | string;
  meta: unknown;
}
export interface HistoryInvoice {
  status: string;
  issuedAt: Date | string | null;
  nfseNumber: string | null;
  nfseIssuedAt: Date | string | null;
  paidAt: Date | string | null;
  amountCents: number;
  paidCents: number | null;
  lastPaymentAt: Date | string | null;
}
export interface HistoryLine {
  kind: "ABERTA" | "NOTA" | "ENVIADA" | "PARCIAL" | "PAGA";
  text: string;
}

const TZ = "America/Sao_Paulo";
const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Data "seca" gravada à meia-noite UTC não pode virar a véspera no Brasil. */
export function historyDate(d: Date | string): string {
  const dt = new Date(d);
  const seca = dt.getTime() % 86_400_000 === 0;
  return dt.toLocaleDateString("pt-BR", { timeZone: seca ? "UTC" : TZ });
}

export const SEND_CHANNELS = { EMAIL: "por e-mail", WHATSAPP: "pelo WhatsApp" } as const;
export type SendChannel = keyof typeof SEND_CHANNELS;
export const SEND_CONTENTS = {
  BOLETO_E_NOTA: "Boleto e nota fiscal enviados",
  BOLETO: "Boleto enviado",
  NOTA: "Nota fiscal enviada",
} as const;
export type SendContent = keyof typeof SEND_CONTENTS;

export function invoiceHistory(inv: HistoryInvoice, logs: HistoryLog[]): HistoryLine[] {
  const out: { at: number; ordem: number; line: HistoryLine }[] = [];
  const add = (at: Date | string, ordem: number, line: HistoryLine) => {
    // Ordena por DIA: emissão vem sem hora e o envio com hora, no mesmo dia.
    const [d, m, y] = historyDate(at).split("/").map(Number);
    out.push({ at: Date.UTC(y, m - 1, d), ordem, line });
  };

  if (inv.issuedAt) add(inv.issuedAt, 0, { kind: "ABERTA", text: `Aberta em ${historyDate(inv.issuedAt)}` });
  if (inv.nfseIssuedAt) {
    add(inv.nfseIssuedAt, 1, { kind: "NOTA", text: `Nota fiscal${inv.nfseNumber ? ` nº ${inv.nfseNumber}` : ""} emitida em ${historyDate(inv.nfseIssuedAt)}` });
  }
  for (const l of logs) {
    const meta = (l.meta ?? {}) as Record<string, unknown>;
    if (l.action === "ENVIADO") {
      const at = typeof meta.em === "string" ? meta.em : l.createdAt;
      const oQue = SEND_CONTENTS[meta.conteudo as SendContent] ?? "Enviada";
      const canal = SEND_CHANNELS[meta.canal as SendChannel] ?? "";
      add(at, 2, { kind: "ENVIADA", text: `${oQue}${canal ? ` ${canal}` : ""}${meta.para ? ` para ${meta.para}` : ""} em ${historyDate(at)}` });
    }
  }
  if (inv.status === "PAGO" && inv.paidAt) {
    add(inv.paidAt, 3, { kind: "PAGA", text: `Paga em ${historyDate(inv.paidAt)}` });
  } else if (inv.status === "ABERTO" && (inv.paidCents ?? 0) > 0 && inv.lastPaymentAt) {
    add(inv.lastPaymentAt, 3, { kind: "PARCIAL", text: `Recebido ${brl(inv.paidCents!)} em ${historyDate(inv.lastPaymentAt)}` });
  }
  return out.sort((a, b) => a.at - b.at || a.ordem - b.ordem).map((x) => x.line);
}
