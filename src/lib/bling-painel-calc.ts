/**
 * Contas do Painel financeiro. Só cálculo, sem banco e sem rede — testado em
 * scripts/test-bling-painel.ts.
 *
 * Datas são sempre o DIA ("YYYY-MM-DD"): conta que vence hoje não está atrasada,
 * a qualquer hora do dia.
 */

export interface PainelTitulo {
  blingId: string;
  contato: string;
  descricao: string | null;
  openCents: number;
  dia: string;
}

export interface Soma {
  cents: number;
  qtd: number;
}

export interface Semana {
  de: string;
  ate: string;
  entraCents: number;
  saiCents: number | null;
}

const DIA_MS = 86_400_000;
const utc = (dia: string) => new Date(`${dia}T12:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const somaDias = (dia: string, n: number) => iso(new Date(utc(dia).getTime() + n * DIA_MS));

/** Último dia do mês de `dia`, deslocado `meses` pra frente. */
export function fimDoMes(dia: string, meses = 0): string {
  const [y, m] = dia.split("-").map(Number);
  return iso(new Date(Date.UTC(y, m + meses, 0, 12)));
}

const soma = (ts: PainelTitulo[]): Soma => ({ cents: ts.reduce((s, t) => s + t.openCents, 0), qtd: ts.length });

export function resumo(titulos: PainelTitulo[], hoje: string): { atrasado: Soma; ateFimDoMes: Soma; depois: Soma } {
  const fim = fimDoMes(hoje);
  return {
    atrasado: soma(titulos.filter((t) => t.dia < hoje)),
    ateFimDoMes: soma(titulos.filter((t) => t.dia >= hoje && t.dia <= fim)),
    depois: soma(titulos.filter((t) => t.dia > fim)),
  };
}

/**
 * Semanas de domingo a sábado (como o Fluxo de Caixa do Bling), de hoje até o
 * fim do mês. Faltando menos de 14 dias, vai até o fim do mês seguinte — senão
 * o gráfico some justo na virada. `pagar` nulo = quem olha não vê contas a pagar.
 */
export function semanas(receber: PainelTitulo[], pagar: PainelTitulo[] | null, hoje: string): Semana[] {
  const fimMes = fimDoMes(hoje);
  const fim = somaDias(hoje, 14) > fimMes ? fimDoMes(hoje, 1) : fimMes;
  const out: Semana[] = [];
  for (let de = hoje; de <= fim; ) {
    const sabado = somaDias(de, 6 - utc(de).getUTCDay());
    const ate = sabado < fim ? sabado : fim;
    const na = (t: PainelTitulo) => t.dia >= de && t.dia <= ate;
    out.push({ de, ate, entraCents: soma(receber.filter(na)).cents, saiCents: pagar ? soma(pagar.filter(na)).cents : null });
    de = somaDias(ate, 1);
  }
  return out;
}

export interface Atrasado {
  contato: string;
  cents: number;
  qtd: number;
  desde: string;
}

/** Atrasados juntos por contato, do maior valor pro menor. */
export function atrasadosPorContato(titulos: PainelTitulo[], hoje: string): Atrasado[] {
  const m = new Map<string, Atrasado>();
  for (const t of titulos) {
    if (t.dia >= hoje) continue;
    const a = m.get(t.contato);
    if (!a) m.set(t.contato, { contato: t.contato, cents: t.openCents, qtd: 1, desde: t.dia });
    else {
      a.cents += t.openCents;
      a.qtd += 1;
      if (t.dia < a.desde) a.desde = t.dia;
    }
  }
  return [...m.values()].sort((a, b) => b.cents - a.cents || a.desde.localeCompare(b.desde));
}
