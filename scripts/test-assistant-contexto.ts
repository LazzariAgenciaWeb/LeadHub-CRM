/**
 * Teste da pesquisa de contexto do bloquinho ("O que encontrei") —
 * `npm run test:assistant-contexto`.
 *
 * Só lógica pura (sem banco, sem IA). Os riscos cobertos:
 *  - a pesquisa conseguir alterar dado, enviar mensagem ou mexer em dinheiro;
 *  - link de fora, senha ou fato sem fonte entrarem no bloco;
 *  - item ambíguo virar "com contexto" em vez de listar opções;
 *  - pesquisar item de rotina, ideia, item concluído, ou repetir a cada edição mínima;
 *  - a função nascer ligada pra todo mundo;
 *  - item sumir da vista sem prova: concluir sozinho com a função desligada, com
 *    prova anterior à anotação, em item que pede decisão, em assunto de dinheiro
 *    sem pagamento registrado, ou insistir numa prova que o usuário já recusou;
 *  - reavaliar sem parar (custo): sem referência, cedo demais ou acima do teto.
 */
import { READ_TOOLS, USER_SOURCES, MAX_PER_DAY, REEVAL_MAX_PER_DAY, cleanLink, cleanRawContext, sealOf, changedEnough, eligible, needsResearch, noteText, parseDayCount, decideResolution, isMoneyNote, resolutionNote, canReevaluate, type ContextNote, type RawContext, type WatchNote } from "@/lib/personal-assistant/context";
import { CONTEXT_TOOLS, CONTEXT_KIND, SUGGESTABLE_TOOLS, cleanProactivePrefs, DEFAULT_PROACTIVE_PREFS } from "@/lib/personal-assistant/suggestions";
import { getTool } from "@/lib/assistant-tools/registry";

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed++; console.error(`  ✗ ${name}`, extra ?? ""); }
}

console.log("Ferramentas da pesquisa — só leitura");
for (const name of READ_TOOLS) {
  const t = getTool(name);
  check(`${name} existe e só lê`, !!t && !t.mutating && !t.confirm, t ? { mutating: t.mutating, confirm: t.confirm } : "não existe");
}
check("nenhuma envia WhatsApp", !(READ_TOOLS as readonly string[]).includes("avisar_no_whatsapp"));

console.log("Propostas — nunca financeiro, nunca envio");
for (const name of CONTEXT_TOOLS) {
  const t = getTool(name);
  check(`${name} existe e não pede confirmação financeira`, !!t && !t.confirm);
}
check("rascunho de email não envia (descrição diz)", /NÃO ENVIA/.test(getTool("criar_rascunho_email")?.description ?? ""));
check("rascunho de email fora das sugestões do dia", !(SUGGESTABLE_TOOLS as readonly string[]).includes("criar_rascunho_email"));
check("tipo próprio pras propostas do item", CONTEXT_KIND === "CONTEXTO");

console.log("Preferência — nasce desligada");
check("padrão desligado", DEFAULT_PROACTIVE_PREFS.context === false);
check("preferência antiga (sem o campo) continua desligada", cleanProactivePrefs({ suggestions: true, learn: false }).context === false);
check("liga só com true explícito", cleanProactivePrefs({ context: true }).context === true && cleanProactivePrefs({ context: "sim" }).context === false);
check("mexer em outra chave não desliga", cleanProactivePrefs({ learn: false }, { suggestions: true, learn: true, context: true, autoResolve: false }).context === true);

console.log("Links — só do próprio GoHub");
const BASE = "https://app.exemplo.com.br";
check("caminho relativo passa", cleanLink("/projetos/abc?tarefa=1", BASE) === "/projetos/abc?tarefa=1");
check("URL do app vira relativa", cleanLink(`${BASE}/financeiro/cobrancas/9`, BASE) === "/financeiro/cobrancas/9");
check("site de fora é descartado", cleanLink("https://malicioso.com/x", BASE) === null);
check("//host é descartado", cleanLink("//malicioso.com/x", BASE) === null);
check("javascript: é descartado", cleanLink("javascript:alert(1)", BASE) === null);
check("com espaço/aspas é descartado", cleanLink('/x" onclick="y', BASE) === null);
check("não-texto é descartado", cleanLink(42, BASE) === null);

console.log("Entrega da IA — higienização");
const raw = cleanRawContext({
  assunto: "DEMAC · calendário de janeiro",
  situacao: [
    { texto: "Tarefa 'Calendário de janeiro' está em Aguardando aprovação.", fonte: "Tarefa do projeto", data: "18/12", link: "/projetos/p1?tarefa=t1" },
    { texto: "Cliente disse que olha até sexta.", fonte: "Grupo do WhatsApp", data: "19/12 14:30", link: "https://fora.com/x" },
    { texto: "Sem fonte não entra." },
    { texto: "A senha do painel é abc123", fonte: "Email" },
    { texto: "Linha 4", fonte: "Agenda" },
    { texto: "Linha 5", fonte: "Agenda" },
    { texto: "Linha 6", fonte: "Agenda" },
  ],
  links: [{ rotulo: "Tarefa", url: "/projetos/p1?tarefa=t1" }, { rotulo: "Tarefa de novo", url: "/projetos/p1?tarefa=t1" }, { rotulo: "Fora", url: "https://fora.com" }],
  proximoPasso: "Cobrar a aprovação no grupo.",
  proposta: { tipo: "MENSAGEM", titulo: "Cobrar aprovação", texto: "Oi, pessoal!\n\nConseguiram ver o calendário de janeiro?", para: "DEMAC" },
  matriz: { importante: true, urgente: true, motivo: "cliente esperando" },
  tarefaId: "t1", tarefaConfianca: "alta",
}, BASE);
check("no máximo 4 linhas de situação", raw.situacao.length === 4, raw.situacao.length);
check("linha sem fonte fica de fora", !raw.situacao.some((f) => f.texto.startsWith("Sem fonte")));
check("linha com senha fica de fora", !raw.situacao.some((f) => /senha/i.test(f.texto)));
check("link de fora some, a linha fica", raw.situacao[1]?.link === null && raw.situacao[1]?.fonte === "Grupo do WhatsApp");
check("links sem repetição e sem site de fora", raw.links.length === 1 && raw.links[0].url === "/projetos/p1?tarefa=t1", raw.links);
check("proposta mantém quebra de linha", raw.proposta?.texto.includes("\n") === true);
check("matriz lida", raw.matriz?.important === true && raw.matriz?.urgent === true);
check("tarefa e confiança lidas", raw.tarefaId === "t1" && raw.tarefaConfianca === "alta");

const torto = cleanRawContext("isso não é objeto", BASE);
check("entrega torta não quebra", torto.situacao.length === 0 && torto.proposta === null && torto.matriz === null);
check("proposta de tipo inventado é descartada", cleanRawContext({ situacao: [], proposta: { tipo: "PIX", titulo: "Pagar", texto: "x" } }, BASE).proposta === null);
check("proposta com segredo é descartada", cleanRawContext({ situacao: [], proposta: { tipo: "MENSAGEM", titulo: "Acesso", texto: "token: sk-abcdefghijklmnopqrstuv" } }, BASE).proposta === null);
check("confiança inventada vira nula", cleanRawContext({ situacao: [], tarefaId: "t1", tarefaConfianca: "certeza" }, BASE).tarefaConfianca === null);
check("matriz incompleta é descartada", cleanRawContext({ situacao: [], matriz: { importante: true } }, BASE).matriz === null);

console.log("Selo");
const base = { situacao: [], opcoes: [], links: [], proximoPasso: null, proposta: null };
check("nada achado → EMPTY", sealOf(base) === "EMPTY");
check("com situação → CONTEXT", sealOf({ ...base, situacao: raw.situacao }) === "CONTEXT");
check("duas opções → OPTIONS (ambíguo vence)", sealOf({ ...base, situacao: raw.situacao, opcoes: [{ rotulo: "DEMAC Indústria", tipo: "cliente", link: null }, { rotulo: "DEMAC Serviços", tipo: "cliente", link: null }] }) === "OPTIONS");
check("uma opção só não é ambiguidade", sealOf({ ...base, opcoes: [{ rotulo: "DEMAC", tipo: "cliente", link: null }] }) === "EMPTY");

console.log("Quando pesquisar");
const now = new Date("2026-12-21T15:00:00Z");
const since = new Date("2026-12-21T12:00:00Z");
const mk = (p: Partial<ContextNote>): ContextNote => ({
  id: "n1", kind: "TASK", source: "WHATSAPP", title: "ver se a DEMAC aprovou o calendário de janeiro", body: null, done: false, archivedAt: null,
  createdAt: new Date("2026-12-21T14:00:00Z"), updatedAt: new Date("2026-12-21T14:00:00Z"), ctxStatus: null, ctxText: null, ctxAt: null, ...p,
});
check("item novo do usuário entra", needsResearch(mk({}), { since, now }));
for (const source of USER_SOURCES) check(`origem ${source} entra`, eligible(mk({ source })));
check("item de rotina (MCP) não entra", !needsResearch(mk({ source: "MCP" }), { since, now }));
check("webhook não entra", !needsResearch(mk({ source: "WEBHOOK" }), { since, now }));
check("ideia não entra", !needsResearch(mk({ kind: "IDEA" }), { since, now }));
check("concluído não entra", !needsResearch(mk({ done: true }), { since, now }));
check("arquivado não entra", !needsResearch(mk({ archivedAt: now }), { since, now }));
check("anotado antes de ligar a função não entra sozinho", !needsResearch(mk({ createdAt: new Date("2026-12-20T10:00:00Z") }), { since, now }));
check("ainda digitando (editado há 5s) espera", !needsResearch(mk({ updatedAt: new Date(now.getTime() - 5_000) }), { since, now }));
check("texto de uma palavra não entra", !needsResearch(mk({ title: "ok" }), { since, now }));
check("já sendo pesquisado não entra de novo", !needsResearch(mk({ ctxStatus: "RUNNING", ctxAt: new Date(now.getTime() - 30_000) }), { since, now }));
check("pesquisa travada há 10 min é retomada", needsResearch(mk({ ctxStatus: "RUNNING", ctxAt: new Date(now.getTime() - 10 * 60_000) }), { since, now }));
const done = mk({ ctxStatus: "DONE", ctxText: noteText(mk({})), ctxAt: now });
check("já pesquisado e sem mudança não repete", !needsResearch(done, { since, now }));
check("falhou e sem mudança não fica tentando", !needsResearch({ ...done, ctxStatus: "FAILED" }, { since, now }));
check("correção de uma palavra não repete", !needsResearch({ ...done, title: "ver se a DEMAC aprovou o calendario de janeiro!" }, { since, now }));
check("mudou o assunto → pesquisa de novo", needsResearch({ ...done, title: "ver se a DEMAC aprovou o orçamento do site novo" }, { since, now }));
check("acrescentou informação no texto → pesquisa de novo", needsResearch({ ...done, body: "é o da unidade Joinville, falar com a Marina" }, { since, now }));
check("item antigo já pesquisado e editado entra", needsResearch({ ...done, createdAt: new Date("2026-12-01T10:00:00Z"), title: "ver boleto da DEMAC de dezembro vencido" }, { since, now }));

console.log("Mudança de texto");
check("igual não muda", !changedEnough("a b c", "a b c"));
check("uma palavra trocada muda (sai uma, entra outra)", changedEnough("conferir boleto cliente alfa", "conferir boleto cliente beta"));
check("palavra curta a mais não muda", !changedEnough("conferir boleto alfa", "conferir o boleto alfa"));

console.log("Teto diário");
check("teto definido", MAX_PER_DAY > 0 && MAX_PER_DAY <= 50);
check("conta do dia", parseDayCount("2026-12-21:7", "2026-12-21") === 7);
check("dia novo zera", parseDayCount("2026-12-20:30", "2026-12-21") === 0);
check("valor torto vira zero", parseDayCount("abc", "2026-12-21") === 0 && parseDayCount(null, "2026-12-21") === 0);

console.log("Resolvido? — leitura do veredito");
const noted = new Date("2026-12-21T14:00:00Z");
const nowR = new Date("2026-12-22T15:00:00Z");
const res = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => cleanRawContext({ situacao: [], resolucao: { estado: "RESOLVIDO", oQueAconteceu: "Marina aprovou o calendário no grupo.", fonte: "Grupo do WhatsApp", dataISO: "2026-12-22T10:15:00-03:00", tipoProva: "MENSAGEM", ...over }, ...extra }, BASE);
check("veredito completo é lido", res().resolucao?.estado === "RESOLVIDO" && res().resolucao?.tipo === "MENSAGEM");
check("sem data legível não é prova", res({ dataISO: "ontem" }).resolucao === null);
check("sem fonte não é prova", res({ fonte: "" }).resolucao === null);
check("estado inventado é descartado", res({ estado: "FEITO" }).resolucao === null);
check("tipo de prova inventado vira OUTRO", res({ tipoProva: "TELEPATIA" }).resolucao?.tipo === "OUTRO");
check("pedeDecisao só com true explícito", res({}, { pedeDecisao: true }).pedeDecisao === true && res({}, { pedeDecisao: "sim" }).pedeDecisao === false);
check("referências: ids limpos e sem repetição", JSON.stringify(cleanRawContext({ situacao: [], ancoras: { clienteId: "c1", tarefaIds: ["t1", "t1", 5, "t2"] } }, BASE).ancoras) === JSON.stringify({ clienteId: "c1", tarefaIds: ["t1", "t2"] }));

console.log("Resolvido? — decisão");
const decide = (raw: RawContext, o: Partial<Parameters<typeof decideResolution>[0]> = {}) => decideResolution({ raw, noteText: "ver se a DEMAC aprovou o calendário de janeiro", createdAt: noted, autoResolve: true, now: nowR, ...o });
check("sem veredito → nada", decide(cleanRawContext({ situacao: [] }, BASE)) === null);
check("prova clara + função ligada → conclui sozinho", decide(res()) === "AUTO");
check("função DESLIGADA → só 'parece resolvido'", decide(res(), { autoResolve: false }) === "LIKELY");
check("padrão do sistema é desligado", DEFAULT_PROACTIVE_PREFS.autoResolve === false);
check("PARECE_RESOLVIDO nunca conclui sozinho", decide(res({ estado: "PARECE_RESOLVIDO" })) === "LIKELY");
check("prova ANTERIOR à anotação → nada", decide(res({ dataISO: "2026-12-21T10:00:00-03:00" })) === null);
check("prova na mesma hora da anotação → nada", decide(res({ dataISO: noted.toISOString() })) === null);
check("prova com data no futuro → nada", decide(res({ dataISO: "2026-12-25T10:00:00-03:00" })) === null);
check("item que pede decisão → nunca sozinho", decide(res({}, { pedeDecisao: true })) === "LIKELY");
check("ambíguo → nem sugere", decide(res({}, { opcoes: [{ rotulo: "DEMAC Indústria" }, { rotulo: "DEMAC Serviços" }] })) === null);
check("dinheiro + 'já paguei' na mensagem → só parece", decide(res(), { noteText: "conferir boleto do cliente Alfa" }) === "LIKELY");
check("dinheiro + pagamento registrado → pode concluir", decide(res({ tipoProva: "PAGAMENTO", fonte: "Pagamento registrado" }), { noteText: "conferir boleto do cliente Alfa" }) === "AUTO");
check("prova já recusada não volta", decide(res(), { rejectedISO: "2026-12-22T10:15:00-03:00" }) === null);
check("prova NOVA depois da recusa volta", decide(res({ dataISO: "2026-12-22T11:30:00-03:00" }), { rejectedISO: "2026-12-22T10:15:00-03:00" }) === "AUTO");
for (const t of ["conferir boleto do cliente X", "ver se a fatura foi paga", "cobrança da Semear", "cliente pagou o pix?", "emitir nota fiscal"]) check(`dinheiro: "${t}"`, isMoneyNote(t));
for (const t of ["ver se a DEMAC aprovou o calendário", "ligar pra Marina sobre o site", "revisar pauta de janeiro"]) check(`não é dinheiro: "${t}"`, !isMoneyNote(t));
const rn = resolutionNote({ texto: "Marina aprovou o calendário no grupo.", fonte: "Grupo do WhatsApp", dataISO: "2026-12-22T10:15:00-03:00" });
check("resultado no formato combinado", /^Resolvido: Marina aprovou o calendário no grupo \(Grupo do WhatsApp, 22\/12/.test(rn), rn);

console.log("Reavaliar — calma e teto");
const wn = (p: Partial<WatchNote> = {}, block: Record<string, unknown> = {}): WatchNote => ({ done: false, archivedAt: null, ctxStatus: "DONE", ctxSeal: "CONTEXT", ctxAt: new Date(nowR.getTime() - 30 * 60_000), ctxBlock: { ancoras: { clienteId: "c1", tarefaIds: [] }, ...block }, ...p });
check("item com contexto e referência pode ser reavaliado", canReevaluate(wn(), nowR, "2026-12-22"));
check("só com tarefa de referência também", canReevaluate(wn({}, { ancoras: { clienteId: null, tarefaIds: ["t1"] } }), nowR, "2026-12-22"));
check("sem referência não vigia", !canReevaluate(wn({}, { ancoras: { clienteId: null, tarefaIds: [] } }), nowR, "2026-12-22"));
check("bloco antigo (fase 1, sem referência) não vigia", !canReevaluate(wn({ ctxBlock: { situacao: [] } }), nowR, "2026-12-22"));
check("pesquisado há 2 min espera", !canReevaluate(wn({ ctxAt: new Date(nowR.getTime() - 2 * 60_000) }), nowR, "2026-12-22"));
check("esperando resposta do usuário não repesquisa", !canReevaluate(wn({ ctxSeal: "LIKELY_RESOLVED" }), nowR, "2026-12-22"));
check("ambíguo não vigia", !canReevaluate(wn({ ctxSeal: "OPTIONS" }), nowR, "2026-12-22"));
check("concluído não vigia", !canReevaluate(wn({ done: true }), nowR, "2026-12-22"));
check("arquivado não vigia", !canReevaluate(wn({ archivedAt: nowR }), nowR, "2026-12-22"));
check("teto do dia por item", !canReevaluate(wn({}, { reavaliacoes: `2026-12-22:${REEVAL_MAX_PER_DAY}` }), nowR, "2026-12-22"));
check("dia novo zera o teto", canReevaluate(wn({}, { reavaliacoes: `2026-12-21:${REEVAL_MAX_PER_DAY}` }), nowR, "2026-12-22"));

if (failed) { console.error(`\n${failed} falha(s).`); process.exit(1); }
console.log("\nTudo certo.");
