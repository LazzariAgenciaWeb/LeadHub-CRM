/**
 * Teste da memória de longo prazo e da voz do assistente pessoal —
 * `npm run test:assistant-memoria-voz`.
 *
 * Só a lógica pura (sem banco, sem OpenAI). Os riscos cobertos:
 *  - memória duplicar o mesmo fato, ou guardar senha/cartão;
 *  - a voz LER markdown, link, id e emoji em voz alta;
 *  - preferência inválida derrubar o padrão;
 *  - o histórico do app deixar de enxergar o WhatsApp (ou misturar o MCP).
 */
import { sameFact, looksLikeSecret, cleanCategory, cleanMemoryContent, MEMORY_MAX_CHARS } from "@/lib/personal-assistant/memory";
import { speechText, cleanVoicePrefs, DEFAULT_VOICE_PREFS, SPEECH_MAX_CHARS } from "@/lib/personal-assistant/voice";
import { spokenResumo } from "@/lib/personal-assistant/reminders";
import { historyChannels } from "@/lib/personal-assistant/engine";
import { ALL_TOOLS, getTool } from "@/lib/assistant-tools/registry";
import type { FilaDoDia, FilaItem } from "@/lib/assistant-tools/fila";

let failed = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed++; console.error(`  ✗ ${name}`, extra ?? ""); }
}

console.log("Memória — mesmo fato");
check("igual ignorando caixa/acento", sameFact("Prefere respostas curtas.", "prefere respostas CURTAS"));
check("um contém o outro", sameFact("A Kelly cuida do financeiro", "A Kelly cuida do financeiro e das cobranças da agência"));
check("mesmas palavras em outra ordem", sameFact("Não agenda reunião antes das 9h de segunda", "De segunda não agenda reunião antes das 9h"));
check("fatos diferentes não se juntam", !sameFact("A Kelly cuida do financeiro", "O João cuida do suporte"));
check("frases curtas diferentes não se juntam", !sameFact("Gosta de café", "Gosta de chá"));

console.log("Memória — segredo fica de fora");
check("senha", looksLikeSecret("A senha do painel é abc123"));
check("chave de api", looksLikeSecret("api key: 12345"));
check("token com prefixo", looksLikeSecret("usa o sk-ant-abcdefghijklmnop1234"));
check("cartão", looksLikeSecret("cartão 4111 1111 1111 1111"));
check("fato normal passa", !looksLikeSecret("Prefere reuniões depois das 10h"));
check("falar de senha sem revelar passa", !looksLikeSecret("Troca as senhas dos clientes a cada 6 meses"));

console.log("Memória — limpeza");
check("categoria inválida vira GERAL", cleanCategory("xpto") === "GERAL");
check("categoria aceita minúscula", cleanCategory("pessoa") === "PESSOA");
check("conteúdo é cortado no teto", cleanMemoryContent("a".repeat(MEMORY_MAX_CHARS + 50)).length === MEMORY_MAX_CHARS);
check("espaços e quebras viram um espaço", cleanMemoryContent("  um\n\n fato   só ") === "um fato só");

console.log("Memória — ferramentas registradas");
for (const n of ["lembrar_fato", "listar_memorias", "atualizar_memoria", "esquecer_memoria"]) check(n, !!getTool(n));
check("ordem estável no fim da lista (cache do prompt)", ALL_TOOLS.slice(-7).map((t) => t.name).join(",") === "lembrar_fato,listar_memorias,atualizar_memoria,esquecer_memoria,listar_sugestoes,aprovar_sugestao,dispensar_sugestao");
check("nomes de ferramenta continuam únicos", new Set(ALL_TOOLS.map((t) => t.name)).size === ALL_TOOLS.length);

console.log("Voz — texto pra falar");
const spoken = speechText("## Resumo\n\n- **Ligar** pro _Fulano_ 🔥\n- Ver [o chamado](https://app.exemplo.com/chamados/1) (id=cmabc123)\nLink: https://x.com/y\n\nTotal: R$ 2.154,90.");
check("sem markdown", !/[*_#`]/.test(spoken), spoken);
check("sem link", !/https?:/.test(spoken), spoken);
check("sem id", !/id\s*=/.test(spoken), spoken);
check("sem emoji", !/\p{Extended_Pictographic}/u.test(spoken), spoken);
check("mantém o rótulo do link", spoken.includes("o chamado"), spoken);
check("mantém o valor em reais", spoken.includes("R$ 2.154,90"), spoken);
check("itens de lista viram frases", spoken.includes("Ligar pro Fulano."), spoken);
const long = speechText("Frase número um. ".repeat(300));
check("corta no teto", long.length <= SPEECH_MAX_CHARS + 40, long.length);
check("avisa que o resto está no texto", long.endsWith("O restante está no texto."));
check("corta em fim de frase", long.replace(" O restante está no texto.", "").endsWith("."));
check("só emoji/link vira vazio", speechText("🔥 https://a.b/c") === "");

console.log("Voz — preferências");
check("padrão: áudio só quando mandar áudio", DEFAULT_VOICE_PREFS.whatsapp === "audio" && DEFAULT_VOICE_PREFS.daily === false);
check("lixo cai no padrão", JSON.stringify(cleanVoicePrefs({ voice: "robo", whatsapp: "talvez", daily: "sim" })) === JSON.stringify(DEFAULT_VOICE_PREFS));
check("patch parcial preserva o resto", JSON.stringify(cleanVoicePrefs({ daily: true }, { voice: "onyx", whatsapp: "always", daily: false })) === JSON.stringify({ voice: "onyx", whatsapp: "always", daily: true }));

console.log("Voz — resumo da manhã falado");
const item = (kind: FilaItem["kind"], title: string, overdue = false): FilaItem => ({ id: title, kind, title, overdue });
const fila: FilaDoDia = {
  esperandoPorMim: [item("whatsapp", "Padaria Central"), item("chamado", "Banner do site")],
  hoje: [item("tarefa", "Enviar proposta", true), item("lembrete", "Ligar pro contador")],
  atrasadosAntigos: [item("tarefa", "Velha")],
  followUps: [item("followup", "Ótica Visão")],
  semProximaAcao: [], financeiro: [], bloquinho: [], entradaCount: 0, generatedAt: new Date().toISOString(),
};
const resumo = spokenResumo("Diego", fila, [{ time: "15:00", title: "Reunião de pauta", meet: true }]);
check("cumprimenta pelo nome", resumo.startsWith("Bom dia, Diego."), resumo);
check("fala a agenda", resumo.includes("às 15:00, Reunião de pauta"), resumo);
check("singular e plural certos", resumo.includes("1 conversa esperando resposta") && resumo.includes("2 tarefas pra hoje") && resumo.includes("1 chamado,"), resumo);
check("avisa atraso", resumo.includes("1 tarefa já está atrasada"), resumo);
check("cita só os 3 primeiros", resumo.includes("Pra começar: Padaria Central; Enviar proposta; Ligar pro contador."), resumo);
check("triagem dos antigos", resumo.includes("1 item atrasado há mais de uma semana"), resumo);
check("sem nada de markdown/emoji", speechText(resumo) === resumo, resumo);
const vazio = spokenResumo("Ana", { ...fila, esperandoPorMim: [], hoje: [], followUps: [], atrasadosAntigos: [] }, []);
check("fila vazia", vazio.includes("Nada pendente") && vazio.includes("Sem reunião marcada hoje."), vazio);
check("sem agenda conectada não inventa reunião", !spokenResumo("Ana", fila, null).includes("agenda") && !spokenResumo("Ana", fila, null).includes("reunião"));

console.log("Histórico — canais");
check("app enxerga o WhatsApp", historyChannels("APP").join() === "APP,WHATSAPP");
check("WhatsApp enxerga o app", historyChannels("WHATSAPP").join() === "APP,WHATSAPP");
check("MCP fica isolado", historyChannels("MCP").join() === "MCP");

if (failed) { console.error(`\n${failed} falha(s).`); process.exit(1); }
console.log("\nTudo certo.");
