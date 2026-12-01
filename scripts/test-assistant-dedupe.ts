/**
 * Dedupe do bloquinho (similarity): quando um item novo é "o mesmo assunto"
 * de um aberto e vira acréscimo em vez de item novo.
 *
 * Caso real (01/12/2026): o lembrete "DigitalOcean fatura 2026-10 paga" tinha
 * 7 assuntos diferentes colados — inclusive um alerta crítico do MongoDB —
 * porque o ano "2026" contava como número de fatura em comum.
 *
 * Rodar: npm run test:assistant-dedupe (não toca no banco)
 */
import { similarity } from "@/lib/personal-assistant/dedupe";

const LIMIAR = 0.5;
let falhas = 0;
function caso(a: string, b: string, mesmo: boolean) {
  const s = similarity(a, b);
  const ok = mesmo ? s >= LIMIAR : s < LIMIAR;
  if (!ok) falhas++;
  console.log(`${ok ? "✓" : "✗"} ${mesmo ? "junta  " : "separa "} ${s.toFixed(2)}  "${a}" × "${b}"`);
}

const DO = "DigitalOcean fatura 2026-10 paga";

// Assuntos diferentes que só tinham data/ano em comum → NÃO juntar.
caso("Verificar vulnerabilidade MongoDB no DigitalOcean (CVE-2026-118383)", DO, false);
caso("Renovar imbr.com.br — remoção em 26/12/2026", DO, false);
caso("Confirmar com Kelly o DAS 11/2026 da AZZ", DO, false);
caso("Pagar Hostmach — venceu 22/10/2026", "Conferir Turbocloud — venceu 13/10/2026", false);
caso("Relatório 2026 da Friolog", "Planejamento 2026 da Mania", false);

// Só a marca em comum (sem número de fatura) fica separado de propósito:
// duplicar um aviso é melhor que esconder um assunto diferente dentro de outro.
caso("DigitalOcean out/2026 pago — US$ 28,80", DO, false);

// Mesmo assunto → continua juntando.
caso("DigitalOcean invoice 2026-10 pago", DO, true);
caso("Pagar Hostmach 407546 — venceu 22/10", "Hostmach 407546 ainda em aberto", true);
caso("Renovar imbr.com.br — remoção 26/12", "Pagar registro.br imbr.com.br — remoção 26/12", true);
caso("Conferir Turbocloud 1138505 — R$ 380 venceu 13/10", "Turbocloud fatura 1138505 em aberto", true);

console.log(falhas ? `\n✗ ${falhas} caso(s) falharam` : "\n✓ tudo certo");
process.exit(falhas ? 1 : 0);
