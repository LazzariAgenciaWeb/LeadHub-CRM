/**
 * Teste do roteamento de modelo, das sugestões com aprovação e do aprendizado
 * de rotinas — `npm run test:assistant-proativo`.
 *
 * Só lógica pura (sem banco, sem IA). Os riscos cobertos:
 *  - mensagem de dinheiro/exclusão cair no modelo barato;
 *  - sugestão propor ferramenta financeira, ou repetir a mesma coisa todo dia;
 *  - data da sugestão cair em fim de semana;
 *  - resposta torta da IA derrubar o resumo, ou segredo virar "rotina".
 */
import { classifyDifficulty, isCheaper, pickModel } from "@/lib/personal-assistant/routing";
import { buildCandidates, nextWorkday9h, resolveInput, weekKey, formatSuggestionsBlock, suggestionsPromptBlock, cleanProactivePrefs, DEFAULT_PROACTIVE_PREFS, SUGGESTABLE_TOOLS, NEXT_WORKDAY_9H } from "@/lib/personal-assistant/suggestions";
import { parseRoutineFacts, factsToCandidates, buildRoutinePrompt } from "@/lib/personal-assistant/routines";
import { getTool } from "@/lib/assistant-tools/registry";
import type { FilaDoDia, FilaItem } from "@/lib/assistant-tools/fila";

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed++; console.error(`  ✗ ${name}`, extra ?? ""); }
}

console.log("Roteamento — mensagens simples");
for (const t of ["anota: ideia de reels pra padaria", "me lembra amanhã às 9h de ligar pro João", "o que tenho pra hoje?", "feito", "cria tarefa: enviar wireframe sexta", "aprovar 1", "adia isso pra segunda"]) {
  check(t, classifyDifficulty(t) === "simple");
}
console.log("Roteamento — ficam no modelo principal");
for (const t of [
  "lança uma cobrança de R$ 500 pra Padaria",
  "registra o pagamento da Ótica",
  "cancela o chamado do banner",
  "apaga esse lembrete",
  "como está o cliente Ótica Visão?",
  "me faz um resumo da semana",
  "escreve um e-mail pro cliente explicando o atraso",
  "o que você sugere priorizar hoje?",
  "delega isso pra Kelly",
  "anota a ideia e depois cria um chamado pra Clínica",
  "x".repeat(300),
]) check(t.slice(0, 50), classifyDifficulty(t) === "complex");
check("com ação pendente, até 'sim' é complexo", classifyDifficulty("sim", { hasPending: true }) === "complex");

console.log("Roteamento — escolha do modelo");
check("sonnet é mais barato que opus", isCheaper("claude-sonnet-5", "claude-opus-5"));
check("haiku é mais barato que sonnet", isCheaper("claude-haiku-4-5", "claude-sonnet-5"));
check("opus não é mais barato que sonnet", !isCheaper("claude-opus-5", "claude-sonnet-5"));
check("mesmo modelo não roteia", !isCheaper("claude-sonnet-5", "claude-sonnet-5"));
const base = { mainModel: "claude-opus-5", fastModel: "claude-sonnet-5", enabled: true };
check("simples → rápido", pickModel({ ...base, text: "anota: comprar café" }).model === "claude-sonnet-5");
check("complexo → principal", pickModel({ ...base, text: "lança cobrança de R$ 100" }).model === "claude-opus-5");
check("desligado → principal", pickModel({ ...base, enabled: false, text: "anota: comprar café" }).routed === false);
check("principal já barato → não troca", pickModel({ ...base, mainModel: "claude-haiku-4-5", text: "anota: comprar café" }).model === "claude-haiku-4-5");

console.log("Sugestões — regras");
const item = (kind: FilaItem["kind"], id: string, title: string, extra: Partial<FilaItem> = {}): FilaItem => ({ id, kind, title, ...extra });
const fila: FilaDoDia = {
  esperandoPorMim: [],
  hoje: [],
  atrasadosAntigos: [item("pessoal", "n1", "Trocar foto do perfil"), item("lembrete", "n2", "Ligar pro contador"), item("tarefa", "t9", "Tarefa de lead antiga")],
  followUps: [
    item("followup", "l1", "Retornar para Ótica Visão", { leadId: "l1", tag: "Oportunidade" }),
    item("followup", "l2", "Padaria Central esfriando (sem contato há dias)", { leadId: "l2", tag: "Lead" }),
    item("followup", "l3", "Retornar para Clínica Sorriso", { leadId: "l3", tag: "Lead" }),
  ],
  semProximaAcao: [item("projeto_parado", "p1", "Site da Padaria", { sub: "Padaria · sem tarefa aberta desde 01/12" })],
  financeiro: [item("financeiro", "f1", "3 cobranças atrasadas")],
  bloquinho: [], entradaCount: 0, generatedAt: new Date().toISOString(),
};
const now = new Date("2026-12-21T12:00:00-03:00"); // segunda
const routine = Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, title: `Alerta ${i}` }));
const cands = buildCandidates({ fila, staleRoutine: routine, leadsWithOpenTask: new Set(["l1"]), now });
const byTool = (t: string) => cands.filter((c) => c.tool === t);
check("arquivar parados: só itens do bloquinho", JSON.stringify(cands[0].input) === JSON.stringify({ ids: ["n1", "n2"] }), cands[0]);
check("arquivar rotina antiga da Entrada", byTool("arquivar_itens").length === 2 && (byTool("arquivar_itens")[1].input.ids as string[]).length === 6);
check("follow-up: pula lead que já tem tarefa", byTool("criar_tarefa_lead").map((c) => c.input.leadId).join() === "l2,l3");
check("follow-up: nome limpo no título", byTool("criar_tarefa_lead")[0].title === "Criar tarefa pra retomar contato com Padaria Central", byTool("criar_tarefa_lead")[0].title);
check("projeto parado vira tarefa", byTool("criar_tarefa_projeto")[0]?.input.projetoId === "p1");
check("nunca sugere ferramenta fora da lista", cands.every((c) => (SUGGESTABLE_TOOLS as readonly string[]).includes(c.tool)));
check("nada de financeiro nas sugestões", !cands.some((c) => /cobran|pagamento|fatur/i.test(c.tool + c.title)));
check("ferramentas sugeríveis existem e não pedem confirmação", SUGGESTABLE_TOOLS.every((t) => { const d = getTool(t); return !!d && !d.confirm; }));
check("chaves únicas", new Set(cands.map((c) => c.dedupeKey)).size === cands.length);
check("mesma situação = mesma chave (não repete)", buildCandidates({ fila, staleRoutine: routine, leadsWithOpenTask: new Set(["l1"]), now })[0].dedupeKey === cands[0].dedupeKey);
check("ordem dos ids não muda a chave", buildCandidates({ fila: { ...fila, atrasadosAntigos: [...fila.atrasadosAntigos].reverse() }, staleRoutine: [], leadsWithOpenTask: new Set(), now })[0].dedupeKey === cands[0].dedupeKey);
check("follow-up pode voltar na semana seguinte", buildCandidates({ fila, staleRoutine: [], leadsWithOpenTask: new Set(), now: new Date("2026-12-28T12:00:00-03:00") }).find((c) => c.tool === "criar_tarefa_lead")!.dedupeKey !== byTool("criar_tarefa_lead")[0].dedupeKey);
check("pouca rotina antiga não vira sugestão", buildCandidates({ fila: { ...fila, atrasadosAntigos: [] }, staleRoutine: routine.slice(0, 4), leadsWithOpenTask: new Set(), now }).every((c) => c.tool !== "arquivar_itens"));
check("fila limpa = nenhuma sugestão", buildCandidates({ fila: { ...fila, atrasadosAntigos: [], followUps: [], semProximaAcao: [] }, staleRoutine: [], leadsWithOpenTask: new Set(), now }).length === 0);

console.log("Sugestões — datas");
check("semana ISO", weekKey(new Date("2026-12-21T12:00:00")) === "2026-W52" && weekKey(new Date("2027-01-01T12:00:00")) === "2026-W53", weekKey(new Date("2026-12-21T12:00:00")));
check("segunda → terça 9h", nextWorkday9h(new Date("2026-12-21T12:00:00-03:00")) === "2026-12-22T09:00:00-03:00", nextWorkday9h(new Date("2026-12-21T12:00:00-03:00")));
check("sexta → segunda 9h", nextWorkday9h(new Date("2026-12-25T18:00:00-03:00")) === "2026-12-28T09:00:00-03:00", nextWorkday9h(new Date("2026-12-25T18:00:00-03:00")));
check("sábado → segunda 9h", nextWorkday9h(new Date("2026-12-26T10:00:00-03:00")) === "2026-12-28T09:00:00-03:00");
check("23h em Brasília ainda é 'hoje'", nextWorkday9h(new Date("2026-12-21T23:30:00-03:00")) === "2026-12-22T09:00:00-03:00", nextWorkday9h(new Date("2026-12-21T23:30:00-03:00")));
const resolved = resolveInput({ leadId: "l2", dueAt: NEXT_WORKDAY_9H }, now);
check("marcador de data resolvido ao aprovar", resolved.dueAt === "2026-12-22T09:00:00-03:00" && resolved.leadId === "l2");

console.log("Sugestões — textos e preferências");
check("sem sugestão, sem bloco no resumo", formatSuggestionsBlock([]) === null && suggestionsPromptBlock([]) === "");
check("bloco numerado no resumo", formatSuggestionsBlock([{ title: "A" }, { title: "B" }])!.includes("1. A\n2. B"));
check("prompt leva os ids", suggestionsPromptBlock([{ id: "abc", title: "A" }]).includes("(id=abc)"));
check("padrão: sugestões e rotinas ligadas", DEFAULT_PROACTIVE_PREFS.suggestions && DEFAULT_PROACTIVE_PREFS.learn);
check("patch parcial preserva o resto", JSON.stringify(cleanProactivePrefs({ learn: false })) === JSON.stringify({ suggestions: true, learn: false, context: false, autoResolve: false }));
check("lixo cai no padrão", JSON.stringify(cleanProactivePrefs("xx")) === JSON.stringify(DEFAULT_PROACTIVE_PREFS));

console.log("Rotinas — leitura da resposta da IA");
const good = parseRoutineFacts('```json\n{"fatos":[{"fato":"Revisa o financeiro toda sexta à tarde","categoria":"ROTINA","evidencia":"pediu a fila de cobrança em 3 sextas"},{"fato":"revisa o financeiro toda sexta a tarde.","categoria":"ROTINA"},{"fato":"A senha do painel é abc123","categoria":"GERAL"},{"fato":"Prefere respostas curtas","categoria":"xpto"},{"fato":"Terceiro fato válido qualquer","categoria":"GERAL"}]}\n```');
check("lê JSON dentro de cerca de código", good.length === 2, good);
check("tira duplicado e segredo", good.map((f) => f.fato).join("|") === "Revisa o financeiro toda sexta à tarde|Prefere respostas curtas", good);
check("categoria inválida vira GERAL", good[1].categoria === "GERAL");
check("no máximo 2 fatos", good.length <= 2);
for (const bad of ["", "não achei nada", "{", '{"fatos":"x"}', '{"fatos":[1,null,{"fato":5}]}', '{"outra":[]}']) check(`resposta torta não quebra: ${bad || "(vazia)"}`, parseRoutineFacts(bad).length === 0);
check("lista vazia é resultado válido", parseRoutineFacts('{"fatos":[]}').length === 0);

console.log("Rotinas — viram sugestão de memória");
const mem = factsToCandidates(good, ["Prefere respostas curtas e diretas"]);
check("pula o que já é sabido", mem.length === 1 && mem[0].input.fato === "Revisa o financeiro toda sexta à tarde", mem);
check("aprovar grava pela ferramenta de memória", mem[0].tool === "lembrar_fato" && mem[0].kind === "MEMORIA");
check("título pergunta antes de guardar", mem[0].title === "Percebi: Revisa o financeiro toda sexta à tarde. Guardo na memória?", mem[0].title);
check("detalhe mostra de onde tirou", mem[0].detail!.includes("3 sextas"));
check("chave estável sem acento/caixa", factsToCandidates([{ fato: "REVISA o financeiro toda sexta a tarde", categoria: "ROTINA" }], [])[0].dedupeKey === mem[0].dedupeKey);
const prompt = buildRoutinePrompt([{ content: "me   lembra\nde revisar o financeiro " + "x".repeat(400), at: new Date("2026-12-18T15:00:00-03:00") }], ["Prefere respostas curtas"]);
check("prompt leva a memória atual", prompt.includes("- Prefere respostas curtas"));
check("mensagem longa é cortada e em uma linha", prompt.split("\n").at(-1)!.length < 320 && prompt.includes("me lembra de revisar"));

if (failed) { console.error(`\n${failed} falha(s).`); process.exit(1); }
console.log("\nTudo certo.");
