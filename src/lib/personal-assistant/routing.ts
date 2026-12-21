import { prisma } from "@/lib/prisma";

/**
 * Roteamento por dificuldade: mensagem simples (anotar, lembrar, "o que tenho
 * hoje?", "feito") vai pro modelo mais barato; o resto fica no modelo principal.
 *
 * A decisão é por regra, sem chamada extra de IA — senão o "economizar"
 * custaria uma chamada a mais. Na dúvida, fica no modelo principal: errar pra
 * cima só custa uns centavos; errar pra baixo pode fazer besteira.
 *
 * Só vale pro Claude (Anthropic). Na OpenAI o padrão já é o modelo barato.
 * Ajustes globais (SUPER_ADMIN) em Configurações → Integrações → IA:
 *   `assistant_routing` ("on" | "off", padrão on) e `assistant_fast_model`.
 */

export const FAST_MODEL_DEFAULT = "claude-sonnet-5";
export type Difficulty = "simple" | "complex";

const SIMPLE_MAX_CHARS = 220;

/** Dinheiro, exclusão e cancelamento: sempre no modelo principal. */
const SENSITIVE = /\b(cobran[cç]|pagamento|pagou|paguei|fatur|boleto|nota fiscal|\bnf\b|estorn|reembols|desconto|contrato|cancel|exclu|apag|delet|remov)|r\$|\d+\s*reais/i;

/** Pedido que exige raciocínio, redação ou visão geral. */
const THINKING = /\b(analis|compar|planej|estrat[eé]g|diagn[oó]st|prioriz|organiz|reorganiz|relat[oó]rio|proposta|redig|redij|escrev|rascunh|e-?mail|explic|por ?qu[eê]|como (est[aá]|anda|vai)|resum|vis[aã]o geral|o que (voc[eê] )?(acha|sugere|recomenda)|suger|sugir|recomend|me d[aá] ideias|triagem|revis|avali|decid|vale a pena|linha do tempo|hist[oó]rico|deleg|transfer|reatribu)/i;

/** Vários pedidos na mesma mensagem. */
const MULTI = /(\be depois\b|\bem seguida\b|\btamb[eé]m\b|\bal[eé]m disso\b|;|\n.*\n)/i;

/**
 * Classifica a mensagem do usuário. `hasPending` = há ação esperando
 * confirmação (a resposta "sim" mexe em dinheiro → modelo principal).
 */
export function classifyDifficulty(text: string, opts: { hasPending?: boolean } = {}): Difficulty {
  const t = text.trim();
  if (opts.hasPending) return "complex";
  if (t.length > SIMPLE_MAX_CHARS) return "complex";
  if (SENSITIVE.test(t) || THINKING.test(t) || MULTI.test(t)) return "complex";
  return "simple";
}

const TIER: [RegExp, number][] = [[/haiku/i, 1], [/sonnet/i, 2], [/opus/i, 3]];
const tierOf = (model: string) => TIER.find(([re]) => re.test(model))?.[1] ?? 3;

/** O modelo rápido só entra se for de uma família mais barata que o principal. */
export function isCheaper(fast: string, main: string): boolean {
  return fast !== main && tierOf(fast) < tierOf(main);
}

/** Modelo a usar nesta mensagem. Devolve o principal quando não há o que economizar. */
export function pickModel(args: { text: string; hasPending?: boolean; mainModel: string; fastModel: string; enabled: boolean }): { model: string; routed: boolean } {
  if (!args.enabled || !isCheaper(args.fastModel, args.mainModel)) return { model: args.mainModel, routed: false };
  if (classifyDifficulty(args.text, { hasPending: args.hasPending }) !== "simple") return { model: args.mainModel, routed: false };
  return { model: args.fastModel, routed: true };
}

export async function getRoutingConfig(): Promise<{ enabled: boolean; fastModel: string }> {
  const rows = await prisma.setting.findMany({ where: { key: { in: ["assistant_routing", "assistant_fast_model"] } } });
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  return { enabled: map.assistant_routing?.trim() !== "off", fastModel: map.assistant_fast_model?.trim() || FAST_MODEL_DEFAULT };
}
