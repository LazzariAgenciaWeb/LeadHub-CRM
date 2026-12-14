/**
 * Testa o Painel financeiro (src/lib/bling-painel.ts e bling-painel-calc.ts)
 * com banco falso em memória e respostas falsas do Bling. Não toca banco nem Bling.
 *
 * Executar:
 *   npm run test:bling-painel
 */
process.env.ENCRYPTION_KEY = "a".repeat(64);
process.env.BLING_CLIENT_ID = "test";
process.env.BLING_CLIENT_SECRET = "test";
(process.env as Record<string, string>).NODE_ENV = "test";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
let titulos: Row[] = [];
const integ: Row = {
  id: "i1", companyId: "azz", status: "ACTIVE", panelStatus: null,
  accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: new Date(Date.now() + 3600_000),
};
const tabela = {
  findMany: async ({ where }: Row) => titulos.filter((t) => t.companyId === where.companyId && t.kind === where.kind),
  deleteMany: ({ where }: Row) => () => { titulos = titulos.filter((t) => !(t.companyId === where.companyId && t.kind === where.kind)); },
  createMany: ({ data }: Row) => () => { titulos.push(...data); },
};
// Qualquer outra tabela estoura: o painel não pode encostar em cobrança.
(globalThis as Row).prisma = new Proxy({
  blingTitulo: tabela,
  blingIntegration: {
    findUnique: async () => ({ ...integ }),
    update: async ({ data }: Row) => Object.assign(integ, data),
  },
  $transaction: async (ops: Array<() => void>) => ops.forEach((f) => f()),
}, { get: (t: Row, k: string) => { if (k in t) return t[k]; throw new Error(`painel usou prisma.${String(k)}`); } });

const receber: Row[] = [
  { id: 1, situacao: 1, vencimento: "2026-11-20", valor: 1990, contato: { id: 10, nome: "Cliente T" } },
  { id: 2, situacao: 1, vencimento: "2026-12-13", valor: 100.1, contato: { id: 11, nome: "Cliente H" } },
  { id: 3, situacao: 3, vencimento: "2026-12-18", valor: 400, saldo: 150, contato: { id: 12, nome: "Cliente P" } },
  { id: 4, situacao: 2, vencimento: "2026-12-01", valor: 999, contato: { id: 12, nome: "Cliente P" } }, // recebida
  { id: 5, situacao: 5, vencimento: "2026-12-01", valor: 999, contato: { id: 12, nome: "Cliente P" } }, // cancelada
];
const pagar: Row[] = [
  { id: 21, situacao: 1, vencimento: "2026-12-05", valor: 2500, contato: { id: 30 }, historico: "Benefícios" },
  { id: 22, situacao: 1, vencimento: "2026-12-19", valor: 3400, contato: { id: 31 }, historico: "DAS" },
  { id: 23, situacao: 3, vencimento: "2026-12-20", valor: 1000, saldo: 400, contato: { id: 30 }, historico: "Parcial" },
];
const contatos: Row = { 30: { id: 30, nome: "Fornecedor A" }, 31: { id: 31, nome: "Receita" } };
let pagarNegado = false;
let chamadas: string[] = [];
globalThis.fetch = (async (url: string, init?: Row) => {
  const u = new URL(url);
  const p = u.pathname.replace("/Api/v3", "");
  const q = u.searchParams;
  if (init?.method && init.method !== "GET") throw new Error(`painel tentou ${init.method} ${p}`);
  chamadas.push(p);
  const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
  const dias = (a: string | null, b: string | null) => (Date.parse(b!) - Date.parse(a!)) / 86_400_000;
  if (p.startsWith("/contas/pagar") && pagarNegado)
    return new Response(JSON.stringify({ error: { type: "insufficient_scope" } }), { status: 403 });
  if (p === "/contas/receber" || p === "/contas/pagar") {
    const [a, b] = p === "/contas/receber" ? ["dataInicial", "dataFinal"] : ["dataVencimentoInicial", "dataVencimentoFinal"];
    const de = q.get(a), ate = q.get(b);
    if (dias(de, ate) > 366) return new Response("{}", { status: 400 });
    const rows = (p === "/contas/receber" ? receber : pagar).filter((r) => r.vencimento >= de! && r.vencimento <= ate!);
    if (p === "/contas/receber") return ok(rows); // ignora a situação: o filtro daqui tem que segurar
    // como a listagem de verdade: sem histórico, sem saldo, contato só com o id
    return ok(rows.filter((r) => String(r.situacao) === q.get("situacao")).map(({ id, situacao, vencimento, valor, contato }) => ({ id, situacao, vencimento, valor, contato })));
  }
  const m = /^\/(contas\/receber|contas\/pagar|contatos)\/(\d+)$/.exec(p);
  if (m?.[1] === "contatos") return ok(contatos[m[2]]);
  if (m) return ok((m[1] === "contas/receber" ? receber : pagar).find((r) => String(r.id) === m[2]));
  return new Response("{}", { status: 404 });
}) as typeof fetch;

let fails = 0;
const check = (nome: string, ok: boolean, extra?: unknown) => {
  if (!ok) fails++;
  console.log(`${ok ? "✅" : "❌"} ${nome}`, ok || extra === undefined ? "" : JSON.stringify(extra));
};

(async () => {
  const { encryptSecret } = await import("../src/lib/crypto");
  integ.accessTokenEnc = encryptSecret("tok");
  integ.refreshTokenEnc = encryptSecret("r1");
  const { syncBlingPanel } = await import("../src/lib/bling-painel");
  const { atrasadosPorContato, fimDoMes, resumo, semanas } = await import("../src/lib/bling-painel-calc");
  const de = (kind: string) => titulos.filter((t) => t.kind === kind);
  const tit = (blingId: string) => titulos.find((t) => t.blingId === blingId);

  // ── Leitura ──
  let st = await syncBlingPanel("azz");
  check("as duas listas lidas sem erro", !st.RECEBER.error && !st.PAGAR.error && !!st.RECEBER.at && !!st.PAGAR.at, st);
  check("só entra conta em aberto ou parcial", de("RECEBER").map((t) => t.blingId).join() === "1,2,3", de("RECEBER").map((t) => t.blingId));
  check("parcial conta pelo saldo", tit("3")?.openCents === 15000 && tit("3")?.amountCents === 40000 && tit("23")?.openCents === 40000);
  check("centavos sem erro de arredondamento", tit("2")?.openCents === 10010);
  check("conta a pagar ganha fornecedor e histórico", tit("21")?.contactName === "Fornecedor A" && tit("21")?.description === "Benefícios");
  check("fornecedor repetido é buscado uma vez só", chamadas.filter((c) => c === "/contatos/30").length === 1);

  chamadas = [];
  await syncBlingPanel("azz");
  check("repetir só relê o detalhe das parciais", chamadas.filter((c) => /\/\d+$/.test(c)).sort().join() === "/contas/pagar/23,/contas/receber/3", chamadas.filter((c) => /\/\d+$/.test(c)));
  check("repetir não duplica", titulos.length === 6, titulos.length);

  pagar[1].valor = 3500;
  pagar.shift(); // paga: some da lista de abertas
  await syncBlingPanel("azz");
  check("conta paga sai e valor novo entra", !tit("21") && tit("22")?.openCents === 350000);

  // ── Falhas ──
  pagarNegado = true;
  receber.push({ id: 6, situacao: 1, vencimento: "2026-12-30", valor: 50, contato: { id: 10, nome: "Cliente T" } });
  const atAntes = (integ.panelStatus as Row).PAGAR.at;
  st = await syncBlingPanel("azz");
  check("sem permissão de pagar, receber continua", !!tit("6") && !st.RECEBER.error);
  check("e o erro diz o que fazer, guardando a última leitura", /Contas a pagar/.test(st.PAGAR.error ?? "") && st.PAGAR.at === atAntes && de("PAGAR").length === 2, st.PAGAR);
  pagarNegado = false;
  receber.push({ id: 7, situacao: 1, vencimento: "2026-12-31", contato: { id: 10, nome: "Cliente T" } });
  st = await syncBlingPanel("azz");
  check("conta sem valor não vira total errado em silêncio", !!st.RECEBER.error && de("RECEBER").length === 4 && !st.PAGAR.error, st);

  // ── Contas ──
  const t = (dia: string, openCents: number, contato = "X") => ({ blingId: dia + openCents, contato, descricao: null, openCents, dia });
  const hoje = "2026-12-13"; // domingo
  const rs = [t("2026-11-20", 199000, "T"), t("2026-12-10", 100, "T"), t("2026-12-12", 500, "Z"), t("2026-12-13", 10), t("2026-12-19", 20), t("2026-12-20", 40), t("2026-12-31", 80), t("2027-01-01", 160)];
  const r = resumo(rs, hoje);
  check("vence hoje não é atrasado; dia 31 entra no mês; janeiro não", r.atrasado.cents === 199600 && r.atrasado.qtd === 3 && r.ateFimDoMes.cents === 150 && r.depois.cents === 160, r);
  const s = semanas(rs, [t("2026-12-26", 7)], hoje);
  check("semanas de domingo a sábado até o fim do mês", s.map((x) => `${x.de}/${x.ate}`).join() === "2026-12-13/2026-12-19,2026-12-20/2026-12-26,2026-12-27/2026-12-31", s);
  check("soma das semanas = a receber no mês", s.reduce((n, x) => n + x.entraCents, 0) === r.ateFimDoMes.cents && s[1].saiCents === 7);
  check("sem acesso a pagar, a saída vem nula e não zero", semanas(rs, null, hoje).every((x) => x.saiCents === null));
  const virada = semanas(rs, null, "2026-12-28");
  check("na virada o gráfico vai até o fim do mês seguinte", virada.at(-1)!.ate === "2027-01-31" && virada[0].de === "2026-12-28");
  check("fim do mês em fevereiro e na virada do ano", fimDoMes("2028-02-10") === "2028-02-29" && fimDoMes("2026-12-28", 1) === "2027-01-31" && fimDoMes("2027-01-31", 1) === "2027-02-28");
  const a = atrasadosPorContato(rs, hoje);
  check("atrasados juntos por cliente, maior primeiro", a.length === 2 && a[0].contato === "T" && a[0].cents === 199100 && a[0].qtd === 2 && a[0].desde === "2026-11-20", a);

  const { venceu } = await import("../src/app/(admin)/financeiro/lib");
  const meioDia = (d: string) => new Date(`${d}T12:00:00Z`);
  // 23h de 13/12 em Brasília já é dia 14 em UTC.
  const noite = new Date("2026-12-14T02:00:00Z");
  check("vencido é pelo dia de Brasília, não pela hora", !venceu(meioDia("2026-12-13"), noite) && venceu(meioDia("2026-12-12"), noite));

  console.log(fails ? `\n${fails} FALHA(S)` : "\nTudo certo.");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

export {}; // módulo: sem isto, as variáveis colidem com as dos outros scripts de teste
