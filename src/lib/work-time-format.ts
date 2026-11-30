// Formatação/leitura de tempo estimado — sem prisma, pode ir pro client.

/** 90 → "1h30", 45 → "45 min", 600 → "10h". Pra mostrar com "≈" na frente. */
export function formatMinutos(min: number): string {
  if (min < 60) return `${Math.max(5, Math.round(min / 5) * 5)} min`;
  const arred = Math.round(min / 15) * 15; // quarto de hora basta pra uma estimativa
  const h = Math.floor(arred / 60), m = arred % 60;
  return m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`;
}

/**
 * Texto livre → minutos. "1h30", "2h", "45min", "1,5" (horas). Número solto até
 * 24 é hora ("2" = 2h, que é como a equipe fala); acima disso é minuto ("90").
 * Vazio → null.
 */
export function parseMinutos(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  const s = String(raw).trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  const hm = s.match(/^(\d+)h(?:(\d{1,2})(?:min|m)?)?$/);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2] ?? 0) || null;
  const mm = s.match(/^(\d+)(?:min|m)$/);
  if (mm) return Number(mm[1]) || null;
  const n = Number(s.replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n <= 24 ? n * 60 : n);
}
