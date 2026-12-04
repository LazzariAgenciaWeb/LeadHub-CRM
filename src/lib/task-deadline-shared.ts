/** Prazo das tarefas — parte pura (servidor e tela). */

export const DEFAULT_ADJUST_DAYS = 2;

const TZ = "America/Sao_Paulo";

/** Dia (AAAA-MM-DD) em Brasília. */
function ymdBR(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: TZ });
}

/**
 * Soma dias úteis (seg–sex) contando pelo dia de Brasília. Devolve ao
 * meio-dia de Brasília — o mesmo horário que o campo de prazo grava.
 */
export function addBusinessDaysBR(from: Date, days: number): Date {
  const [y, m, d] = ymdBR(from).split("-").map(Number);
  const cur = new Date(Date.UTC(y, m - 1, d, 12));
  let left = Math.max(0, Math.floor(days));
  while (left > 0) {
    cur.setUTCDate(cur.getUTCDate() + 1);
    const wd = cur.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  const ymd = cur.toISOString().slice(0, 10);
  return new Date(`${ymd}T12:00:00-03:00`);
}
