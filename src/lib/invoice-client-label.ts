/**
 * Descrição da cobrança do jeito que o CLIENTE vê no portal (/meu-espaco).
 *
 * As contas importadas do Bling trazem no fim a referência do sistema antigo
 * ("... - Ultra fatura 10518 (doc 377)", "... - OS 2384 Ultra (ainda não
 * faturada)"). Serve pra agência conferir, não pro cliente: some só na tela
 * dele. O texto gravado não muda (Financeiro interno e sync seguem iguais).
 */
const REF_INTERNA = /(?:^|\s*[-–—]\s*)(?:Ultra\s+fatura\s+\d+|OS\s+\d+\s+Ultra)(?:\s*\([^)]*\))?\s*$/i;

export function clientInvoiceLabel(description: string): string {
  return description.replace(REF_INTERNA, "").trim() || "Cobrança";
}
