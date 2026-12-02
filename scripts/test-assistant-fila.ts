/**
 * Fila do dia (decisões de 02/12/2026): limite de 7 com cotas, resumo das 8h
 * por assunto e agenda sem rotina recorrente só sua. Não toca no banco.
 * Rodar: npm run test:assistant-fila
 */
import { capFila } from "@/lib/assistant-tools/fila-cap";
import { formatResumo, type FilaDoDia, type FilaItem } from "@/lib/assistant-tools/fila";
import { isMeetingWorthShowing } from "@/lib/personal-assistant/agenda";
import { classifyPedido } from "@/lib/assistant-tools/financeiro-whatsapp";

let falhas = 0;
const ok = (nome: string, cond: boolean, extra = "") => { if (!cond) falhas++; console.log(`${cond ? "✓" : "✗"} ${nome}${!cond && extra ? ` — ${extra}` : ""}`); };
const items = (n: number, kind: FilaItem["kind"], extra: Partial<FilaItem> = {}): FilaItem[] => Array.from({ length: n }, (_, i) => ({ id: `${kind}${i}`, kind, title: `${kind} ${i}`, ...extra }));

// 10 conversas não escondem as tarefas de hoje
let c = capFila({ esperandoPorMim: items(10, "whatsapp"), hoje: items(5, "tarefa"), followUps: items(4, "followup") });
ok("limite 7", Object.values(c.visible).flat().length === 7);
ok("cotas 3/3/1", c.visible.esperandoPorMim.length === 3 && c.visible.hoje.length === 3 && c.visible.followUps.length === 1);
ok("resto vai pra depois", c.laterCount === 12);
// sobra de um bloco vazio é preenchida pelos outros
c = capFila({ esperandoPorMim: items(1, "whatsapp"), hoje: items(10, "tarefa"), followUps: [] });
ok("preenche a sobra", c.visible.esperandoPorMim.length === 1 && c.visible.hoje.length === 6);
c = capFila({ esperandoPorMim: items(2, "whatsapp"), hoje: [], followUps: [] });
ok("menos que 7: mostra tudo", c.laterCount === 0 && c.visible.esperandoPorMim.length === 2);

const fila: FilaDoDia = {
  esperandoPorMim: [...items(4, "whatsapp"), ...items(1, "chamado")], hoje: items(2, "tarefa"),
  followUps: [...items(1, "followup", { tag: "Oportunidade" }), ...items(2, "followup", { tag: "Lead" })],
  atrasadosAntigos: [], semProximaAcao: [], financeiro: items(1, "financeiro"), bloquinho: [], entradaCount: 12, generatedAt: "",
};
const r = formatResumo(fila, { agenda: [{ time: "10:00", title: "Reunião DEMAC", meet: true }] });
ok("resumo tem agenda", r.includes("📅 Agenda de hoje") && r.includes("10:00 — Reunião DEMAC (Meet)"));
ok("resumo separa assuntos", ["💬 Esperando resposta", "✅ Pra fazer hoje", "🤝 Negociações", "💰 Financeiro"].every((t) => r.includes(t)));
ok("negociação com etiqueta", r.includes("[Oportunidade]"));
ok("conta o depois e a entrada", r.includes("mais 3 pra depois") && r.includes("12 na Entrada"), r);
const rl = formatResumo({ ...fila, financeiro: [{ id: "fin-1", kind: "whatsapp", title: "Edson aguardando boleto", sub: "manda o boleto", link: "https://app/whatsapp?abrir=55" }] });
ok("pedido do financeiro leva o link e o trecho", rl.includes("Edson aguardando boleto — manda o boleto\n  https://app/whatsapp?abrir=55"), rl);
ok("conversa esperando leva o link", formatResumo({ ...fila, esperandoPorMim: [{ id: "c", kind: "whatsapp", title: "Ana está esperando", link: "https://app/whatsapp?abrir=1" }] }).includes("https://app/whatsapp?abrir=1"));
ok("sem agenda conectada não mostra bloco", !formatResumo(fila, { agenda: null }).includes("Agenda"));

const ev = (x: object) => ({ id: "e", summary: "x", start: {}, end: {}, ...x }) as any;
ok("recorrente só sua sai", !isMeetingWorthShowing(ev({ recurringEventId: "r", attendees: [{ email: "eu", self: true }] })));
ok("recorrente sem convidados sai", !isMeetingWorthShowing(ev({ recurringEventId: "r" })));
ok("recorrente com cliente fica", isMeetingWorthShowing(ev({ recurringEventId: "r", attendees: [{ email: "eu", self: true }, { email: "cliente@x.com" }] })));
ok("evento avulso fica", isMeetingWorthShowing(ev({})));
ok("recusado sai", !isMeetingWorthShowing(ev({ attendees: [{ email: "eu", self: true, responseStatus: "declined" }, { email: "c" }] })));

// WhatsApp do financeiro: pedido de boleto/nota
ok("pede boleto", classifyPedido("Bom dia, pode me mandar o boleto desse mês?") === "boleto");
ok("pede 2ª via", classifyPedido("preciso da 2ª via") === "boleto");
ok("pede nota", classifyPedido("vocês emitiram a nota fiscal?") === "nota");
ok("pede NF", classifyPedido("manda a NF por favor") === "nota");
ok("pede os dois", classifyPedido("boleto e nota de novembro") === "boleto e nota");
ok("agradecimento não conta", classifyPedido("obrigado, recebi") === null);
ok("'anotado' não é nota", classifyPedido("anotado, valeu") === null);

console.log(falhas ? `\n✗ ${falhas} falha(s)` : "\n✓ tudo certo");
process.exit(falhas ? 1 : 0);
