// Sem imports de servidor: usado também na tela do Assistente (client component).

/**
 * Limite da fila: no máximo `max` itens visíveis (decisão do Diego em 02/12/2026: 7),
 * o resto fica em "depois". Cotas pra um bloco não engolir os outros (10 conversas
 * esperando não podem esconder as tarefas de hoje): 3 esperando, 3 hoje,
 * 1 negociação; sobra preenche na mesma ordem. Financeiro fica de fora da conta
 * (é 1–2 linhas de resumo, a Kelly cuida).
 */
export const FILA_MAX = 7;
export type FilaBlock = "esperandoPorMim" | "hoje" | "followUps";
export const FILA_BLOCKS: FilaBlock[] = ["esperandoPorMim", "hoje", "followUps"];
export function capFila<T>(f: Record<FilaBlock, T[]>, max = FILA_MAX): { visible: Record<FilaBlock, T[]>; later: Record<FilaBlock, T[]>; laterCount: number } {
  const quota: Record<FilaBlock, number> = { esperandoPorMim: 3, hoje: 3, followUps: 1 };
  const take: Record<FilaBlock, number> = { esperandoPorMim: 0, hoje: 0, followUps: 0 };
  let left = max;
  for (const b of FILA_BLOCKS) { const n = Math.min(quota[b], f[b].length, left); take[b] = n; left -= n; }
  for (const b of FILA_BLOCKS) { const n = Math.min(f[b].length - take[b], left); take[b] += n; left -= n; }
  const visible = {} as Record<FilaBlock, T[]>, later = {} as Record<FilaBlock, T[]>;
  let laterCount = 0;
  for (const b of FILA_BLOCKS) { visible[b] = f[b].slice(0, take[b]); later[b] = f[b].slice(take[b]); laterCount += later[b].length; }
  return { visible, later, laterCount };
}
