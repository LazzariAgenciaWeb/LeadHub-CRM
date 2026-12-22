/** Cores da bolinha de cada pessoa. Classes literais pro Tailwind enxergar. */
export const PERSON_COLORS = [
  { key: "indigo",  label: "Roxo",         cls: "bg-indigo-500 text-white" },
  { key: "emerald", label: "Verde",        cls: "bg-emerald-600 text-white" },
  { key: "amber",   label: "Amarelo",      cls: "bg-amber-500 text-slate-950" },
  { key: "rose",    label: "Vermelho",     cls: "bg-rose-500 text-white" },
  { key: "sky",     label: "Azul-claro",   cls: "bg-sky-500 text-slate-950" },
  { key: "fuchsia", label: "Magenta",      cls: "bg-fuchsia-600 text-white" },
  { key: "teal",    label: "Turquesa",     cls: "bg-teal-500 text-slate-950" },
  { key: "orange",  label: "Laranja",      cls: "bg-orange-500 text-slate-950" },
  { key: "lime",    label: "Verde-limão",  cls: "bg-lime-400 text-slate-950" },
  { key: "blue",    label: "Azul-escuro",  cls: "bg-blue-700 text-white" },
  { key: "pink",    label: "Rosa-claro",   cls: "bg-pink-300 text-slate-950" },
  { key: "stone",   label: "Cinza",        cls: "bg-stone-400 text-slate-950" },
] as const;

// As 8 primeiras são o ponto de partida do automático; cor nova entra no fim da
// lista pra não trocar a cor de quem já tem.
const AUTO = 8;

export const isPersonColor = (k: unknown): k is string => PERSON_COLORS.some((c) => c.key === k);
export const colorCls = (key: string) => (PERSON_COLORS.find((c) => c.key === key) ?? PERSON_COLORS[0]).cls;

const startAt = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % AUTO;
/** Cor automática de alguém fora da lista da equipe. */
export const fallbackColor = (id: string): string => PERSON_COLORS[startAt(id)].key;

/**
 * Cor de cada pessoa da empresa: a escolhida ou, sem escolha, uma automática
 * que ninguém mais usa (só repete quando a paleta acaba).
 */
export function teamColors(users: { id: string; avatarColor: string | null }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const u of users) if (isPersonColor(u.avatarColor)) out[u.id] = u.avatarColor;
  const used = new Set(Object.values(out));
  // id é cuid (começa pela data): gente nova não muda a cor de quem já estava.
  for (const u of [...users].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (out[u.id]) continue;
    const s = startAt(u.id);
    const free = PERSON_COLORS.map((_, i) => PERSON_COLORS[(s + i) % PERSON_COLORS.length].key).find((k) => !used.has(k));
    out[u.id] = free ?? PERSON_COLORS[s].key;
    used.add(out[u.id]);
  }
  return out;
}
