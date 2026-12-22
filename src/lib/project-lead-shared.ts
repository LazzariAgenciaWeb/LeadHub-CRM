export type ProjectLead = { id: string; name: string; auto: boolean };

/**
 * Responsável do projeto: o escolhido ou, sem escolha, a única pessoa da
 * equipe (auto). Com duas ou mais e ninguém escolhido, fica sem responsável —
 * não dá pra adivinhar quem coordena.
 */
export function resolveLead(p: {
  leadUser: { id: string; name: string } | null;
  members: { user: { id: string; name: string } }[];
}): ProjectLead | null {
  if (p.leadUser) return { id: p.leadUser.id, name: p.leadUser.name, auto: false };
  if (p.members.length === 1) return { id: p.members[0].user.id, name: p.members[0].user.name, auto: true };
  return null;
}
