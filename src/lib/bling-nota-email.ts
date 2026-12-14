/**
 * PDF da nota e registro do envio, pela CÓPIA do e-mail que o Bling manda.
 *
 * O Bling não conta pela API pra quem enviou a nota, e o link dela exige login.
 * Mas todo envio sai com cópia pra caixa da agência, que o GoHub já importa:
 * remetente fixo e anexo "danfse_<id da NFS-e>.pdf". Com o id se acha a cobrança
 * (ClientInvoice.nfseId, gravado pelo bling-sync) e dali saem:
 *   - o PDF, guardado no storage pro cliente abrir sem login no Bling;
 *   - a linha "enviada para X em DD/MM" do histórico (FinanceLog ENVIADO).
 * Envio sem essa cópia não aparece aqui: registra-se à mão na cobrança.
 */

import { prisma } from "./prisma";
import { agencyInvoiceScope, InvoiceOpError, registerInvoiceSend } from "./invoice-ops";
import { downloadEmailAttachment } from "./imap-inbox";
import { putObject, storageEnabled } from "./storage/s3";

const REMETENTE = "do-not-reply@bling.com.br";
const DANFSE = /^danfse_(\d+)\.pdf$/i;

const enderecos = (s: string | null) =>
  (s ?? "").split(/[,;]/).map((x) => (/<([^>]+)>/.exec(x)?.[1] ?? x).trim().toLowerCase()).filter((x) => x.includes("@"));

export async function syncNotasDoEmail(companyId: string, cutoff: Date): Promise<{ pdfs: number; envios: number }> {
  const out = { pdfs: 0, envios: 0 };
  const emails = await prisma.inboxEmail.findMany({
    where: {
      companyId, direction: "IN", fromEmail: REMETENTE, suspicious: false, sentAt: { gte: cutoff },
      attachments: { some: { filename: { startsWith: "danfse_" } } },
    },
    select: {
      id: true, toEmail: true, ccEmail: true, sentAt: true,
      attachments: { select: { id: true, filename: true, contentType: true } },
    },
    orderBy: { sentAt: "asc" },
  });
  if (emails.length === 0) return out;

  const idDaNota = (e: (typeof emails)[number]) => e.attachments.flatMap((a) => DANFSE.exec(a.filename)?.[1] ?? []);
  const invoices = await prisma.clientInvoice.findMany({
    where: { nfseId: { in: [...new Set(emails.flatMap(idDaNota))] }, status: { not: "CANCELADO" }, ...agencyInvoiceScope(companyId) },
    select: { id: true, nfseId: true, nfseFileKey: true },
  });
  if (invoices.length === 0) return out;
  const nossas = new Set(
    (await prisma.emailAccount.findMany({ where: { companyId }, select: { fromEmail: true } })).map((a) => a.fromEmail.trim().toLowerCase()),
  );
  const logs = await prisma.financeLog.findMany({
    where: { companyId, entity: "COBRANCA", action: "ENVIADO", entityId: { in: invoices.map((i) => i.id) } },
    select: { entityId: true, meta: true },
  });
  const jaAnotado = new Set(logs.map((l) => `${l.entityId}|${(l.meta as Record<string, unknown> | null)?.emailId ?? ""}`));

  for (const inv of invoices) {
    for (const e of emails) {
      const anexo = e.attachments.find((a) => DANFSE.exec(a.filename)?.[1] === inv.nfseId);
      if (!anexo) continue;

      if (!inv.nfseFileKey && storageEnabled()) {
        try {
          const file = await downloadEmailAttachment(companyId, anexo.id);
          if (file && file.buffer.subarray(0, 5).toString("latin1") === "%PDF-") {
            const key = `notas/${companyId}/${inv.id}/${inv.nfseId}.pdf`;
            await putObject(key, file.buffer, "application/pdf");
            // Só vale se a nota da cobrança ainda for esta.
            const u = await prisma.clientInvoice.updateMany({ where: { id: inv.id, nfseId: inv.nfseId }, data: { nfseFileKey: key } });
            if (u.count) { inv.nfseFileKey = key; out.pdfs++; }
          }
        } catch (err: any) {
          console.error(`[bling-nota-email] PDF da nota ${inv.nfseId}:`, err?.message ?? err); // tenta de novo na próxima rodada
        }
      }

      // Teste interno (só pra nossas caixas) não é envio ao cliente.
      const para = enderecos(`${e.toEmail},${e.ccEmail ?? ""}`).filter((x) => !nossas.has(x));
      if (para.length === 0 || jaAnotado.has(`${inv.id}|${e.id}`)) continue;
      const pdfs = e.attachments.filter((a) => /\.pdf$/i.test(a.filename)).length;
      try {
        await registerInvoiceSend({
          agencyId: companyId, invoiceId: inv.id, channel: "EMAIL", to: para.join(", "),
          content: pdfs > 1 ? "BOLETO_E_NOTA" : "NOTA", at: e.sentAt, emailId: e.id,
          actor: { name: "Integração Bling" }, source: "bling-email",
        });
        out.envios++;
      } catch (err) {
        if (!(err instanceof InvoiceOpError)) throw err; // já anotado à mão no mesmo dia: segue
      }
    }
  }
  return out;
}
