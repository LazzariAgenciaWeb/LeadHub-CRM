/**
 * Testa o sync Bling → GoHub (src/lib/bling-sync.ts) com banco falso em memória
 * e respostas falsas da API do Bling. Não toca banco nem Bling.
 *
 * Executar:
 *   npm run test:bling
 */
process.env.ENCRYPTION_KEY = "a".repeat(64);
process.env.BLING_CLIENT_ID = "test";
process.env.BLING_CLIENT_SECRET = "test";
(process.env as Record<string, string>).NODE_ENV = "test";

type Row = Record<string, any>;
const D = (s: string) => new Date(s + "T12:00:00Z");

const companies: Row[] = [
  { id: "azz", name: "AZZ", tradeName: null, parentCompanyId: null, document: null, blingContactId: null, slug: "azz" },
  { id: "A", name: "Cliente A Ltda", tradeName: "Cliente A", parentCompanyId: "azz", document: "111", blingContactId: null },
  { id: "B", name: "Cliente B Ltda", tradeName: "Cliente B", parentCompanyId: "azz", document: "222", blingContactId: "b1" },
  { id: "C1", name: "Cliente C", tradeName: null, parentCompanyId: "azz", document: "333", blingContactId: null },
  { id: "C2", name: "Cliente C dup", tradeName: null, parentCompanyId: "azz", document: "333", blingContactId: null },
  { id: "D", name: "Cliente D", tradeName: null, parentCompanyId: "azz", document: null, blingContactId: null },
];
const inv = (o: Row): Row => ({
  status: "ABERTO", paidCents: null, paidAt: null, lastPaymentAt: null, paymentMethod: null, paymentAccount: null,
  externalId: null, boletoUrl: null, invoiceUrl: null, notes: null, canceledAt: null, cancelReason: null, canceledBy: null,
  referenceMonth: null, provider: "manual", clientServiceId: null, saleId: null, ...o,
});
const invoices: Row[] = [
  inv({ id: "inv1", clientCompanyId: "B", description: "Mensal B", amountCents: 50000, dueDate: D("2026-12-10") }),
  inv({ id: "inv2", clientCompanyId: "B", description: "Fatura Ultra 931", amountCents: 30000, dueDate: D("2026-12-20"), externalId: "ULTRA:931" }),
  inv({ id: "inv3", clientCompanyId: "B", description: "Hospedagem", amountCents: 10000, dueDate: D("2026-12-05"), externalId: "BLING:1003" }),
  inv({ id: "inv4", clientCompanyId: "B", description: "Site extra", amountCents: 20000, dueDate: D("2026-12-15"), externalId: "BLING:1004" }),
  inv({ id: "inv5", clientCompanyId: "B", description: "Pago no PIX", amountCents: 15000, dueDate: D("2026-12-12"), externalId: "BLING:1005", status: "PAGO", paidCents: 15000, paidAt: D("2026-12-03") }),
  inv({ id: "inv6", clientCompanyId: "B", description: "Sumiu do Bling", amountCents: 5000, dueDate: D("2026-12-25"), externalId: "BLING:1999" }),
  inv({ id: "inv7", clientCompanyId: "B", description: "Dup 1", amountCents: 90000, dueDate: D("2026-12-10") }),
  inv({ id: "inv8", clientCompanyId: "B", description: "Dup 2", amountCents: 90000, dueDate: D("2026-12-11") }),
];
const svc = (o: Row): Row => ({
  isRecurring: true, status: "ATIVO", billingCycle: "MENSAL", renewsAt: null, startedAt: null, endedAt: null, billingGroup: null,
  label: o.id, service: null, ...o,
});
const services: Row[] = [svc({ id: "svc1", clientCompanyId: "B", amountCents: 70000 })];
const items: Row[] = [];
const skips: Row[] = [];
const logs: Row[] = [];
const integ: Row = {
  id: "i1", companyId: "azz", status: "ACTIVE", autoSync: false, financeCutoff: new Date(Date.UTC(2026, 11, 1)),
  accessTokenEnc: null, refreshTokenEnc: null, tokenExpiresAt: new Date(Date.now() + 3600_000),
};

const scopeOk = (r: Row) => companies.find((c) => c.id === r.clientCompanyId)?.parentCompanyId === "azz";
function matchWhere(r: Row, w: any): boolean {
  if (!w) return true;
  for (const [k, v] of Object.entries(w)) {
    if (k === "AND") { if (!(v as any[]).every((x) => matchWhere(r, x))) return false; continue; }
    if (k === "OR") {
      // escopo da agência ou filtros simples
      const ok = (v as any[]).some((x) => (x.clientCompany ? scopeOk(r) : matchWhere(r, x)));
      if (!ok) return false; continue;
    }
    if (k === "clientCompany") { if (!scopeOk(r)) return false; continue; }
    if (v && typeof v === "object" && !(v instanceof Date)) {
      const o = v as any;
      if ("not" in o && r[k] === o.not) return false;
      if ("in" in o && !o.in.includes(r[k])) return false;
      if ("startsWith" in o && !(String(r[k] ?? "").startsWith(o.startsWith))) return false;
      if ("gte" in o && !(r[k] >= o.gte)) return false;
      continue;
    }
    if (r[k] !== v) return false;
  }
  return true;
}
let seq = 0;
const itemsOf = (invoiceId: string) => items.filter((i) => i.invoiceId === invoiceId).sort((a, b) => a.order - b.order);
const model = (rows: Row[]) => ({
  findMany: async ({ where }: any = {}) =>
    rows.filter((r) => matchWhere(r, where)).map((r) => ({ ...r, ...(rows === invoices ? { items: itemsOf(r.id) } : {}) })),
  createMany: async ({ data }: any) => { for (const d of data) rows.push({ id: `it${++seq}`, ...d }); return { count: data.length }; },
  deleteMany: async ({ where }: any) => {
    const keep = rows.filter((r) => !matchWhere(r, where));
    const count = rows.length - keep.length;
    rows.splice(0, rows.length, ...keep);
    return { count };
  },
  findFirst: async ({ where, include }: any = {}) => {
    const r = rows.find((x) => matchWhere(x, where));
    if (!r) return null;
    const c = companies.find((x) => x.id === r.clientCompanyId);
    return { ...r, ...(include || true ? { clientCompany: { name: c?.name } } : {}) };
  },
  findUnique: async ({ where }: any) => {
    const r = rows.find((x) => Object.entries(where).every(([k, v]) => x[k] === v));
    return r ? { ...r } : null;
  },
  update: async ({ where, data }: any) => {
    const r = rows.find((x) => Object.entries(where).every(([k, v]) => x[k] === v));
    if (!r) throw new Error("not found " + JSON.stringify(where));
    Object.assign(r, data);
    return { ...r };
  },
  updateMany: async ({ where, data }: any) => {
    const hit = rows.filter((x) => matchWhere(x, where));
    hit.forEach((x) => Object.assign(x, data));
    return { count: hit.length };
  },
  upsert: async ({ where, update }: any) => {
    const r = rows.find((x) => Object.entries(where).every(([k, v]) => x[k] === v));
    if (!r) throw new Error("upsert sem linha no teste");
    return Object.assign(r, update);
  },
  create: async ({ data }: any) => {
    const { items: nested, ...plain } = data;
    const r: Row = { id: `new${++seq}`, ...plain };
    if (rows === invoices) Object.assign(r, inv(r), plain, { id: r.id });
    for (const it of nested?.create ?? []) items.push({ id: `it${++seq}`, invoiceId: r.id, ...it });
    rows.push(r);
    return { ...r };
  },
});
const emails: Row[] = []; // caixa de entrada da agência
const fake: any = {
  company: model(companies),
  clientInvoice: model(invoices),
  clientInvoiceItem: model(items),
  clientService: model(services),
  billingSkip: model(skips),
  financeLog: { findMany: async ({ where }: any) => logs.filter((l) => matchWhere(l, where)), create: async ({ data }: any) => { logs.push(data); return data; } },
  blingIntegration: model([integ]),
  inboxEmail: { findMany: async ({ where }: any) => emails.filter((e) => e.fromEmail === where.fromEmail && !e.suspicious && e.sentAt >= where.sentAt.gte) },
  emailAccount: { findMany: async () => [{ fromEmail: "financeiro@azz.com.br" }] },
  $executeRaw: async () => 0,
  $transaction: async (fn: any) => fn(fake),
};
(globalThis as any).prisma = fake;

// ── Bling falso ──
const contas: Row[] = [
  { id: 1001, situacao: 1, vencimento: "2026-12-12", valor: 500, contato: { id: "b1" }, historico: "Mensal B dez", linkBoleto: "https://boleto/1001" },
  { id: 1002, situacao: 1, vencimento: "2026-12-20", valor: 320, contato: { id: "b1" }, numeroDocumento: "931", historico: "Ultra 931" },
  { id: 1003, situacao: 2, vencimento: "2026-12-05", valor: 100, contato: { id: "b1" }, borderos: [77] },
  { id: 1004, situacao: 5, vencimento: "2026-12-15", valor: 200, contato: { id: "b1" } },
  { id: 1005, situacao: 1, vencimento: "2026-12-12", valor: 150, contato: { id: "b1" }, linkBoleto: "https://boleto/1005" },
  { id: 1006, situacao: 1, vencimento: "2026-12-15", valor: 700, contato: { id: "b1" }, historico: "Gestão de mídias dez" },
  { id: 1007, situacao: 1, vencimento: "2026-12-15", valor: 80, contato: { id: "x1", nome: "Novo X" } },
  { id: 1008, situacao: 3, vencimento: "2026-12-18", valor: 400, saldo: 150, contato: { id: "b1" }, historico: "Parcelado", borderos: [{ id: 78 }] },
  { id: 1009, situacao: 1, vencimento: "2026-12-10", valor: 900, contato: { id: "b1" } },
  { id: 1010, situacao: 1, vencimento: "2026-11-20", valor: 999, contato: { id: "b1" } }, // antes do corte
];
const borderos: Record<string, Row> = {
  "77": { id: 77, data: "2026-12-06", portador: { descricao: "Sicoob" }, pagamentos: [{ contato: { id: "b1" }, valorPago: 100 }] },
  "78": { id: 78, data: "2026-12-08", pagamentos: [{ contato: { id: "b1" }, valorPago: 250 }] },
};
const contatos: Row[] = [
  { id: "a0", nome: "CLIENTE A (EXCLUÍDO)", numeroDocumento: "111", situacao: "E" }, // não pode virar conflito com a1
  { id: "a1", nome: "CLIENTE A LTDA", numeroDocumento: "111", situacao: "A" },
  { id: "b1", nome: "CLIENTE B LTDA", numeroDocumento: "222", situacao: "A" },
  { id: "c1", nome: "CLIENTE C", numeroDocumento: "333", situacao: "A" },
  { id: "x1", nome: "NOVO X LTDA", fantasia: "Novo X", numeroDocumento: "999", situacao: "A" },
  { id: "f1", nome: "FORNECEDOR", numeroDocumento: "888", situacao: "A" },
];
const calls: string[] = [];
const notasExtra: Row[] = [];
let contasFora = false; // simula o Bling recusando a listagem de contas
const reqHeaders: Record<string, string>[] = [];
(globalThis as any).fetch = async (url: string, init?: any) => {
  const u = new URL(url);
  reqHeaders.push({ path: u.pathname, ...(init?.headers ?? {}) });
  // Como o Bling de verdade: a API só atende em api.bling.com.br.
  if (u.hostname !== "api.bling.com.br") return new Response(JSON.stringify({ error: { type: "FORBIDDEN" } }), { status: 403 });
  if (u.pathname.endsWith("/oauth/token"))
    return new Response(JSON.stringify({ access_token: "a.b.c", refresh_token: "r2", expires_in: 21600 }), { status: 200 });
  const p = u.pathname.replace("/Api/v3", "");
  calls.push(p + u.search);
  const ok = (data: any) => new Response(JSON.stringify({ data }), { status: 200 });
  if (p === "/contatos/tipos") return ok([{ id: 10, descricao: "Cliente" }, { id: 11, descricao: "Fornecedor" }]);
  if (p === "/contatos" && u.searchParams.get("criterio") !== "1") return ok(contatos.slice(0, 1)); // sem critério = só os últimos
  if (p === "/contatos") return ok(u.searchParams.get("idTipoContato") === "10" ? contatos.filter((c) => c.id !== "f1") : contatos);
  // Filtro de data com mais de 366 dias: 400, como o Bling de verdade.
  for (const [a, b] of [["dataInicial", "dataFinal"], ["dataEmissaoInicial", "dataEmissaoFinal"]]) {
    const de = u.searchParams.get(a), ate = u.searchParams.get(b);
    if (de && ate && (Date.parse(ate) - Date.parse(de)) / 86_400_000 > 366)
      return new Response(JSON.stringify({ error: { type: "BAD_REQUEST", message: "Período do filtro é maior que o permitido." } }), { status: 400 });
  }
  if (p === "/contas/receber" && contasFora) return new Response("{}", { status: 400 });
  if (p === "/contas/receber") return ok(contas); // devolve tudo, inclusive antes do corte (filtro defensivo)
  let m = /^\/contas\/receber\/(\d+)$/.exec(p);
  if (m) return ok(contas.find((c) => String(c.id) === m![1]));
  m = /^\/borderos\/(\d+)$/.exec(p);
  if (m) return ok(borderos[m[1]]);
  if (p === "/nfse") return ok([...notasExtra,
    { id: 3, numero: "1098", situacao: 3, valor: 500, dataEmissao: "2026-12-01", contato: { id: "b1" }, linkPDF: "https://nfse/1098.pdf" }, // cancelada
    { id: 4, numero: "1099", situacao: 0, valor: 500, dataEmissao: "2026-12-01", contato: { id: "b1" }, linkPDF: "https://nfse/1099.pdf" }, // pendente
    { id: 5, situacao: 1, numero: "1100", valor: 500, dataEmissao: "2026-12-01", contato: { id: "b1" }, linkPDF: "https://nfse/1100.pdf" }]);
  return new Response(JSON.stringify({ error: "nope" }), { status: 404 });
};

let fails = 0;
const check = (name: string, cond: boolean, extra?: any) => {
  if (!cond) fails++;
  console.log(`${cond ? "✔" : "✘"} ${name}${!cond && extra !== undefined ? " → " + JSON.stringify(extra) : ""}`);
};

(async () => {
  const { encryptSecret } = await import("../src/lib/crypto");
  integ.accessTokenEnc = encryptSecret("tok");
  integ.refreshTokenEnc = encryptSecret("ref");
  const { previewBling, runBlingSync } = await import("../src/lib/bling-sync");

  // ── Pré-visualização ──
  const snapshot = JSON.stringify({ companies, invoices });
  const pv = await previewBling("azz");
  const cp = pv.clientes;
  check("preview não grava nada", JSON.stringify({ companies, invoices }) === snapshot);
  check("vincula A↔a1 por CNPJ", cp.toLinkHere.length === 1 && cp.toLinkHere[0].companyId === "A", cp.toLinkHere);
  check("conflito CNPJ 333 repetido no GoHub", cp.conflicts.some((c) => c.tipo === "CNPJ_REPETIDO_GOHUB" && c.doc === "333"), cp.conflicts);
  check("candidato a criar aqui = só Novo X (fornecedor fora)", cp.candidatesCreateHere.map((c) => c.blingId).join() === "x1", cp.candidatesCreateHere);
  check("nenhum candidato a criar no Bling", cp.candidatesCreateInBling.length === 0, cp.candidatesCreateInBling);
  check("D sem CNPJ listado", cp.skippedNoDoc.some((s) => s.companyId === "D"));

  const fp = pv.financeiro!;
  const k = (kind: string) => fp.actions.filter((a) => a.kind === kind) as any[];
  console.log("  ações:", fp.actions.map((a: any) => `${a.kind}:${a.blingId ?? a.invoiceId}`).join(" "));
  console.log("  revisar:", fp.review.map((r) => r.motivo.slice(0, 70)));
  check("conta antes do corte ignorada", fp.contasLidas === 9, fp.contasLidas);
  check("corte aparece no dia certo (não na véspera)", fp.cutoff === "2026-12-01", fp.cutoff);
  const janelas = calls.filter((c) => c.startsWith("/contas/receber?")).map((c) => new URLSearchParams(c.split("?")[1]));
  check("contas lidas em janelas, a 1ª começa no corte", janelas.length >= 5 && janelas[0].get("dataInicial") === "2026-12-01", janelas.map(String));
  check("janelas emendam sem buraco nem dia repetido", janelas.every((j, n) =>
    n === 0 || Date.parse(j.get("dataInicial")!) - Date.parse(janelas[n - 1].get("dataFinal")!) === 86_400_000), janelas.map(String));
  contasFora = true;
  const semFin = await previewBling("azz");
  contasFora = false;
  check("financeiro falhou: prévia ainda traz os clientes e o motivo",
    semFin.financeiro === null && semFin.clientes.toLinkHere.length === 1 && /400/.test(semFin.financeiroAviso ?? ""), semFin.financeiroAviso);
  check("1001 liga em inv1 por valor+vencimento", k("VINCULAR").some((a) => a.blingId === "1001" && a.invoiceId === "inv1" && a.por === "VALOR_VENCIMENTO"));
  check("1001 ajusta vencimento + boleto", k("ATUALIZAR").some((a) => a.invoiceId === "inv1" && a.dueDate === "2026-12-12" && a.boletoUrl));
  check("1002 liga em inv2 pelo ULTRA:931", k("VINCULAR").some((a) => a.blingId === "1002" && a.invoiceId === "inv2" && a.por === "ULTRA_DOC"));
  check("1002 ajusta valor 300→320", k("ATUALIZAR").some((a) => a.invoiceId === "inv2" && a.amountCents === 32000));
  check("1003 baixa 100 em 06/12 Sicoob", k("BAIXAR").some((a) => a.invoiceId === "inv3" && a.pay.amountCents === 10000 && a.pay.paidAt.startsWith("2026-12-06") && a.pay.account === "Sicoob"));
  check("1004 cancela inv4", k("CANCELAR").some((a) => a.invoiceId === "inv4"));
  check("1005 pago no GoHub e aberto no Bling → revisar (sem estorno)", fp.review.some((r) => r.blingId === "1005") && !fp.actions.some((a: any) => a.invoiceId === "inv5" && a.kind !== "ATUALIZAR"));
  check("1006 cria com contrato svc1", k("CRIAR").some((a) => a.blingId === "1006" && a.clientServiceId === "svc1" && a.thenPay === null));
  check("1007 sem cliente (x1)", fp.semCliente.some((s) => s.blingContatoId === "x1" && s.contas === 1));
  check("1008 cria + baixa parcial 250", k("CRIAR").some((a) => a.blingId === "1008" && a.thenPay?.amountCents === 25000));
  check("1009 duas candidatas → revisar, não liga", fp.review.some((r) => r.blingId === "1009") && !fp.actions.some((a: any) => a.blingId === "1009"));
  check("inv6 ligada a BLING:1999 que sumiu → revisar", fp.review.some((r) => r.blingId === "1999"));
  check("NFS-e 1100 anexa em inv1", k("NOTA").some((a) => a.invoiceId === "inv1" && a.url.includes("1100")));
  check("amostra crua preenchida", !!fp.amostra?.contaLista && !!fp.amostra?.contaDetalhe);

  // ── Sync de verdade ──
  const rep = await runBlingSync("azz", "manual");
  const I = (id: string) => invoices.find((i) => i.id === id)!;
  console.log("  resultado:", JSON.stringify(rep.financeiro));
  check("sem erros", (rep.financeiro?.erros.length ?? 1) === 0, rep.financeiro?.erros);
  check("A vinculado", companies.find((c) => c.id === "A")!.blingContactId === "a1");
  check("C1/C2 não vinculados", !companies.find((c) => c.id === "C1")!.blingContactId && !companies.find((c) => c.id === "C2")!.blingContactId);
  check("nenhuma empresa criada", companies.length === 6);
  check("inv1 = BLING:1001, venc 12/12, boleto, NFS-e", I("inv1").externalId === "BLING:1001" && I("inv1").dueDate.toISOString().startsWith("2026-12-12") && I("inv1").boletoUrl === "https://boleto/1001" && I("inv1").invoiceUrl?.includes("1100"), I("inv1"));
  check("inv2 = BLING:1002 e 320,00", I("inv2").externalId === "BLING:1002" && I("inv2").amountCents === 32000, I("inv2"));
  check("inv3 PAGO em 06/12", I("inv3").status === "PAGO" && I("inv3").paidCents === 10000 && I("inv3").paidAt.toISOString().startsWith("2026-12-06"), I("inv3"));
  check("inv4 CANCELADO com motivo", I("inv4").status === "CANCELADO" && /Bling/.test(I("inv4").cancelReason), I("inv4"));
  check("inv5 continua PAGO", I("inv5").status === "PAGO");
  const n1006 = invoices.find((i) => i.externalId === "BLING:1006");
  check("1006 criada: provider bling, competência 2026-12, svc1", !!n1006 && n1006.provider === "bling" && n1006.referenceMonth === "2026-12" && n1006.clientServiceId === "svc1", n1006);
  const n1008 = invoices.find((i) => i.externalId === "BLING:1008");
  check("1008 criada ABERTA com 250 recebido (saldo 150)", !!n1008 && n1008.status === "ABERTO" && n1008.paidCents === 25000, n1008);
  check("inv7/inv8 intocadas", !I("inv7").externalId && !I("inv8").externalId);
  check("histórico gravado como Integração Bling", logs.length > 0 && logs.every((l) => l.userName === "Integração Bling"), logs.map((l) => l.userName));
  check("relatório salvo na integração", !!integ.lastSyncReport && integ.lastSyncStatus === "ok", integ.lastSyncStatus);

  // ── 2ª rodada: idempotente ──
  const before = JSON.stringify(invoices);
  const logsBefore = logs.length;
  const rep2 = await runBlingSync("azz", "manual");
  const f2 = rep2.financeiro!;
  check("2ª rodada não muda nada", JSON.stringify(invoices) === before && logs.length === logsBefore, { f2, newLogs: logs.slice(logsBefore) });
  check("2ª rodada: zero criadas/baixadas", f2.criadas === 0 && f2.baixadas === 0 && f2.vinculadas === 0, f2);

  // ── Boleto com vários serviços (cliente G) ──
  const { invoiceParts, billedServiceIds } = await import("../src/lib/invoice-split");
  const { updateInvoice } = await import("../src/lib/invoice-ops");
  companies.push({ id: "G", name: "Clínica G", tradeName: null, parentCompanyId: "azz", document: "444", blingContactId: "g1" });
  contatos.push({ id: "g1", nome: "CLINICA G", numeroDocumento: "444", situacao: "A" });
  const g = (o: Row) => svc({ clientCompanyId: "G", billingGroup: "Boleto único", ...o });
  services.push(
    g({ id: "cons", label: "Consultoria", amountCents: 149000 }),
    g({ id: "gohub", label: "GoHub", amountCents: 34900, billingGroup: " boleto ÚNICO " }),
    g({ id: "mkt", label: "Marketing", amountCents: 166100 }),
    g({ id: "velho", label: "Encerrado", amountCents: 5000, endedAt: D("2026-11-30") }),
    svc({ id: "hosp", clientCompanyId: "G", label: "Hospedagem", amountCents: 14500 }),
  );
  invoices.push(
    inv({ id: "gJan", clientCompanyId: "G", description: "Já existia", amountCents: 350000, dueDate: D("2027-01-27"), referenceMonth: "2027-01" }),
    inv({ id: "gFev", clientCompanyId: "G", description: "Ligada só na consultoria", amountCents: 350000, dueDate: D("2027-02-27"), referenceMonth: "2027-02", clientServiceId: "cons" }),
  );
  const conta = (id: number, venc: string, valor: number, o: Row = {}) => contas.push({ id, situacao: 1, vencimento: venc, valor, contato: { id: "g1" }, historico: `G ${id}`, ...o });
  conta(2001, "2026-12-27", 3500);
  conta(2002, "2026-12-20", 145);
  conta(2003, "2026-12-22", 349); // avulsa com o valor de UM serviço do grupo
  conta(2004, "2027-01-27", 3500);
  conta(2005, "2027-02-27", 3500);
  conta(2006, "2027-03-27", 3400); // não bate
  const run = () => runBlingSync("azz", "manual");
  const byExt = (n: number) => invoices.find((i) => i.externalId === `BLING:${n}`)!;
  const split = (n: number) => itemsOf(byExt(n).id).map((i) => `${i.clientServiceId}:${i.amountCents}`).join(" ");
  const CHEIO = "cons:149000 gohub:34900 mkt:166100";
  const somaOk = () => invoices.every((i) => { const it = itemsOf(i.id); return it.length === 0 || (it.reduce((n, x) => n + x.amountCents, 0) === i.amountCents && !i.clientServiceId); });

  const gp = (await previewBling("azz")).financeiro!;
  check("preview mostra a divisão e não grava", items.length === 0 && (gp.actions.find((a: any) => a.blingId === "2001") as any)?.items.length === 3);
  let r = await run();
  check("sem erros com divisão", r.financeiro!.erros.length === 0, r.financeiro!.erros);
  check("3.500 vira UMA cobrança dividida em 3", invoices.filter((i) => i.externalId === "BLING:2001").length === 1 && split(2001) === CHEIO && byExt(2001).clientServiceId === null, split(2001));
  check("hospedagem (sem grupo) liga direto no serviço", byExt(2002).clientServiceId === "hosp" && split(2002) === "");
  check("avulsa de 349 não vira 'GoHub'", byExt(2003).clientServiceId === null && split(2003) === "");
  check("avulsa com boleto do mês no lugar não pede revisão", !r.revisar.some((x) => x.blingId === "2003"), r.revisar);
  check("cobrança que já existia é ligada e dividida", byExt(2004).id === "gJan" && split(2004) === CHEIO);
  check("aberta ligada a um serviço só é redividida", byExt(2005).id === "gFev" && split(2005) === CHEIO && byExt(2005).clientServiceId === null);
  check("3.400 não bate: entra sem divisão e vai pra revisão", split(2006) === "" && r.revisar.some((x) => x.blingId === "2006" && /Boleto único/.test(x.motivo)), r.revisar);
  check("fila: os 3 serviços contam como faturados em dez", ["cons", "gohub", "mkt", "hosp"].every((s) => billedServiceIds(invoices.filter((i) => i.referenceMonth === "2026-12").map((i) => ({ clientServiceId: i.clientServiceId, items: itemsOf(i.id) as any }))).has(s)));

  const b4 = JSON.stringify([invoices, items]);
  await run();
  check("repetir o sync não muda a divisão", JSON.stringify([invoices, items]) === b4);

  // Reajuste do serviço não mexe no que já foi cobrado
  services.find((s) => s.id === "cons")!.amountCents = 160000;
  await run();
  check("reajuste não muda meses já cobrados", split(2001) === CHEIO && split(2004) === CHEIO);
  // O valor da conta mudou no Bling: refaz com os valores novos
  contas.find((c) => c.id === 2004)!.valor = 3610;
  contas.find((c) => c.id === 2005)!.valor = 3000;
  r = await run();
  check("conta reajustada no Bling é redividida", byExt(2004).amountCents === 361000 && split(2004) === "cons:160000 gohub:34900 mkt:166100", split(2004));
  check("valor novo que não bate perde a divisão e vai pra revisão", byExt(2005).amountCents === 300000 && split(2005) === "" && r.revisar.some((x) => x.blingId === "2005"), r.revisar);
  check("soma dos itens = valor da cobrança, sempre", somaOk());

  // Recebimentos
  borderos["90"] = { id: 90, data: "2026-12-28", pagamentos: [{ contato: { id: "g1" }, valorPago: 1000 }] };
  Object.assign(contas.find((c) => c.id === 2001)!, { situacao: 3, borderos: [90] });
  await run();
  const parts = (n: number) => invoiceParts({ ...(byExt(n) as any), items: itemsOf(byExt(n).id) });
  let p = parts(2001);
  check("parcial de 1.000 repartido sem sobrar centavo", p.parts.map((x) => x.receivedCents).join() === "42572,9971,47457" && p.parts.reduce((n, x) => n + x.receivedCents, 0) === 100000, p.parts);
  borderos["91"] = { id: 91, data: "2026-12-30", pagamentos: [{ contato: { id: "g1" }, valorPago: 2512.34 }] };
  Object.assign(contas.find((c) => c.id === 2001)!, { situacao: 2, borderos: [90, 91] });
  await run();
  p = parts(2001);
  check("quitado com juros: cada serviço recebe o seu, juros à parte", byExt(2001).status === "PAGO" && p.parts.every((x) => x.receivedCents === x.amountCents) && p.extraCents === 1234, p);

  // Desconto: recebeu 3.400 de 3.610 e a diferença foi perdoada na cobrança
  borderos["92"] = { id: 92, data: "2027-01-27", pagamentos: [{ contato: { id: "g1" }, valorPago: 3400 }] };
  Object.assign(contas.find((c) => c.id === 2004)!, { situacao: 2, borderos: [92] });
  r = await run();
  check("recebido a menos fica aberto e vai pra revisão", byExt(2004).status === "ABERTO" && r.revisar.some((x) => x.blingId === "2004"));
  await updateInvoice({ agencyId: "azz", invoiceId: byExt(2004).id, amountCents: 340000, actor: { name: "Integração Bling" }, source: "teste" });
  p = parts(2004);
  check("diferença perdoada: desconto proporcional, soma 3.400", byExt(2004).status === "PAGO" && itemsOf(byExt(2004).id).length === 3 && p.parts.reduce((n, x) => n + x.receivedCents, 0) === 340000 && somaOk(), p);

  // Cancelada e refeita no Bling na mesma rodada; serviço ignorado no mês
  services.find((s) => s.id === "cons")!.amountCents = 149000;
  conta(2010, "2027-04-27", 3500);
  await run();
  contas.find((c) => c.id === 2010)!.situacao = 5;
  conta(2011, "2027-04-28", 3500);
  skips.push({ clientServiceId: "gohub", month: "2027-05" });
  conta(2012, "2027-05-27", 3151);
  conta(2013, "2027-06-27", 3500);
  conta(2014, "2027-06-28", 3500);
  r = await run();
  check("cancelada e refeita: a nova leva a divisão", byExt(2010).status === "CANCELADO" && split(2011) === CHEIO, split(2011));
  check("serviço ignorado no mês sai da soma", split(2012) === "cons:149000 mkt:166100", split(2012));
  check("boleto repetido no mês não divide duas vezes", split(2013) === CHEIO && split(2014) === "" && r.revisar.some((x) => x.blingId === "2014" && /repetida/.test(x.motivo)), r.revisar);
  check("soma dos itens = valor da cobrança no fim de tudo", somaOk());

  // ── Parcelas de uma venda que viraram mensalidade com vários serviços (cliente H) ──
  companies.push({ id: "H", name: "Móveis H", tradeName: null, parentCompanyId: "azz", document: "555", blingContactId: "h1" });
  contatos.push({ id: "h1", nome: "MOVEIS H", numeroDocumento: "555", situacao: "A" });
  const h = (o: Row) => svc({ clientCompanyId: "H", billingGroup: "Boleto único", ...o });
  services.push(
    h({ id: "hcons", label: "Consultoria", amountCents: 40000, startedAt: D("2027-01-01") }),
    h({ id: "hmkt", label: "Marketing", amountCents: 110000, startedAt: D("2027-01-01") }),
    svc({ id: "hhosp", clientCompanyId: "H", label: "Hospedagem", amountCents: 7000 }),
  );
  invoices.push(
    inv({ id: "hv4", clientCompanyId: "H", description: "Venda H (4/12)", amountCents: 150000, dueDate: D("2027-01-15"), referenceMonth: "2027-01", saleId: "v1" }),
    inv({ id: "hv5", clientCompanyId: "H", description: "Venda H (5/12)", amountCents: 150000, dueDate: D("2027-02-15"), referenceMonth: "2027-02", saleId: "v1" }),
    inv({ id: "hpont", clientCompanyId: "H", description: "Venda avulsa", amountCents: 7000, dueDate: D("2027-01-20"), referenceMonth: "2027-01", saleId: "v2" }),
  );
  contas.push(
    { id: 3001, situacao: 1, vencimento: "2027-01-15", valor: 1500, contato: { id: "h1" }, historico: "jan" },
    { id: 3002, situacao: 1, vencimento: "2027-02-15", valor: 1500, contato: { id: "h1" }, historico: "fev" },
    { id: 3003, situacao: 1, vencimento: "2027-01-20", valor: 70, contato: { id: "h1" }, historico: "avulsa" },
  );
  const antesH = invoices.length;
  r = await run();
  check("parcela de venda é ligada (não duplica) e dividida", invoices.length === antesH && byExt(3001).id === "hv4" && split(3001) === "hcons:40000 hmkt:110000" && split(3002) === "hcons:40000 hmkt:110000", [split(3001), split(3002)]);
  check("parcela continua sendo da venda", byExt(3001).saleId === "v1");
  check("venda avulsa com valor de um serviço não é ligada a ele", byExt(3003).id === "hpont" && byExt(3003).clientServiceId === null && split(3003) === "");
  const hh = JSON.stringify([invoices, items]);
  await run();
  check("repetir não muda a venda dividida", JSON.stringify([invoices, items]) === hh && somaOk());

  // ── Endereço, token e formatos da API (doc oficial, dez/2026) ──
  const { blingUrl } = await import("../src/lib/bling");
  check("todas as leituras saíram sem cabeçalho JWT com token antigo", reqHeaders.length > 0 && reqHeaders.every((x) => !x["enable-jwt"]));
  integ.tokenExpiresAt = new Date(0);
  reqHeaders.length = 0;
  companies.push({ id: "I", name: "Cliente I", tradeName: null, parentCompanyId: "azz", document: "666", blingContactId: "i1" });
  contatos.push({ id: "i1", nome: "CLIENTE I", numeroDocumento: "666", situacao: "A" });
  contas.push(
    { id: 4001, situacao: 1, vencimento: "2027-01-15", valor: 60, contato: { id: "i1" }, linkBoleto: "doc.view.php?id=abc" },
    { id: 4002, situacao: 7, vencimento: "2027-01-16", valor: 61, contato: { id: "i1" } },
  );
  const pj = (await previewBling("azz")).financeiro!;
  check("renovação pede token JWT e as leituras passam a usá-lo",
    reqHeaders[0].path.endsWith("/oauth/token") && reqHeaders.every((x) => x["enable-jwt"] === "1") && reqHeaders[1].Authorization === "Bearer a.b.c", reqHeaders.slice(0, 2));
  check("boleto com link relativo vira endereço completo",
    (pj.actions.find((a: any) => a.blingId === "4001") as any)?.boletoUrl === "https://www.bling.com.br/doc.view.php?id=abc");
  check("link com esquema estranho é descartado", blingUrl("javascript:alert(1)") === null && blingUrl("https://x/y") === "https://x/y" && blingUrl("") === null);
  check("situação não tratada vai pra revisão e não cria", pj.review.some((x) => x.blingId === "4002") && !pj.actions.some((a: any) => a.blingId === "4002"));

  // ── Nota na cobrança certa (casos reais de 14/12/2026) ──
  companies.push(
    { id: "V", name: "Consórcio V", tradeName: null, parentCompanyId: "azz", document: "777", blingContactId: "v1" },
    { id: "F", name: "Clínica F", tradeName: null, parentCompanyId: "azz", document: "778", blingContactId: "f9" },
    { id: "G", name: "Cliente G", tradeName: null, parentCompanyId: "azz", document: "779", blingContactId: "g9" },
  );
  contatos.push(
    { id: "v1", nome: "CONSORCIO V", numeroDocumento: "777", situacao: "A" },
    { id: "f9", nome: "CLINICA F", numeroDocumento: "778", situacao: "A" },
    { id: "g9", nome: "CLIENTE G", numeroDocumento: "779", situacao: "A" },
  );
  invoices.push(inv({ id: "f09", clientCompanyId: "F", description: "Site 9/12 (antiga)", amountCents: 210833, dueDate: D("2026-12-15"), referenceMonth: "2026-12", externalId: "BLING:5001" }));
  contas.push(
    { id: 5000, situacao: 1, vencimento: "2026-12-24", valor: 145, contato: { id: "v1" }, historico: "Mensal dez", dataEmissao: "2026-12-14", linkBoleto: "https://boleto/5000" },
    { id: 5001, situacao: 5, vencimento: "2026-12-17", valor: 2108.33, contato: { id: "f9" }, numeroDocumento: "OS2383" }, // substituída
    { id: 5002, situacao: 1, vencimento: "2026-12-17", valor: 2108.33, contato: { id: "f9" }, numeroDocumento: "001083", historico: "Site 9/12", linkBoleto: "https://boleto/5002" },
    { id: 5003, situacao: 1, vencimento: "2027-01-15", valor: 2108.33, contato: { id: "f9" }, numeroDocumento: "OS2384", historico: "Site 10/12" },
    { id: 5004, situacao: 1, vencimento: "2026-12-20", valor: 90, contato: { id: "g9" }, historico: "Igual 1" },
    { id: 5005, situacao: 1, vencimento: "2026-12-21", valor: 90, contato: { id: "g9" }, historico: "Igual 2" },
  );
  notasExtra.push(
    { id: 82, situacao: 1, numero: "1082", valor: 145, dataEmissao: "2026-12-14", contato: { id: "v1" }, link: "https://nfse/1082" },
    { id: 83, situacao: 1, numero: "1083", valor: 2108.33, dataEmissao: "2026-12-14", contato: { id: "f9" }, link: "https://nfse/1083" },
    { id: 84, situacao: 1, numero: "1084", valor: 90, dataEmissao: "2026-12-14", contato: { id: "g9" }, link: "https://nfse/1084" },
  );
  const rn = await run();
  check("nota entra já na rodada que cria a cobrança, com o boleto", byExt(5000).invoiceUrl === "https://nfse/1082" && byExt(5000).boletoUrl === "https://boleto/5000", byExt(5000));
  check("parcelas iguais: nota vai pra conta com o nº dela", byExt(5002).invoiceUrl === "https://nfse/1083" && !byExt(5003).invoiceUrl && !byExt(5001).invoiceUrl, [byExt(5001), byExt(5002), byExt(5003)]);
  check("conta substituída no Bling é cancelada no GoHub", byExt(5001).status === "CANCELADO");
  check("duas contas iguais sem nº: não chuta", !byExt(5004).invoiceUrl && !byExt(5005).invoiceUrl);
  check("aviso da nota em dúvida aparece", JSON.stringify(rn).includes("NFS-e 1084"));
  contas.push({ id: 5006, situacao: 1, vencimento: "2027-01-24", valor: 145, contato: { id: "v1" }, historico: "Mensal jan" });
  await run();
  check("nota de dezembro não cai na mensalidade de janeiro", !byExt(5006).invoiceUrl && byExt(5000).invoiceUrl === "https://nfse/1082");
  notasExtra.find((n) => n.id === 82)!.link = "https://nfse/1082?novo=1"; // o Bling pode trocar o link
  await run();
  check("link trocado no Bling também não leva a nota pra janeiro", !byExt(5006).invoiceUrl);
  notasExtra.push({ id: 90, situacao: 1, numero: "1090", valor: 145, dataEmissao: "2027-01-05", contato: { id: "v1" }, link: "https://nfse/1090" });
  await run();
  check("nota de janeiro vai pra janeiro", byExt(5006).invoiceUrl === "https://nfse/1090" && byExt(5000).invoiceUrl === "https://nfse/1082", byExt(5006));
  check("emissão da conta entra na cobrança nova", byExt(5000).issuedAt?.toISOString().slice(0, 10) === "2026-12-14", byExt(5000));
  contas.find((c) => c.id === 5003)!.dataEmissao = "2026-11-26";
  await run();
  check("emissão que faltava é completada na cobrança que já existia", byExt(5003).issuedAt?.toISOString().slice(0, 10) === "2026-11-26", byExt(5003));

  // ── Histórico da fatura ──
  const { invoiceHistory } = await import("../src/lib/invoice-history");
  const { registerInvoiceSend } = await import("../src/lib/invoice-ops");
  const v = byExt(5000);
  const envio = { agencyId: "azz", invoiceId: v.id, channel: "EMAIL", to: "contas@v.com.br", at: new Date("2026-12-14T14:52:00Z"), actor: { name: "Claude" }, source: "teste" };
  await registerInvoiceSend(envio);
  const erro = async (o: any) => { try { await registerInvoiceSend({ ...envio, ...o }); return ""; } catch (e: any) { return e.message as string; } };
  check("mesmo envio não duplica", (await erro({})).includes("já está no histórico"));
  check("e-mail inválido é recusado", (await erro({ to: "fulano" })).includes("e-mail"));
  check("cobrança cancelada não recebe envio", (await erro({ invoiceId: byExt(5001).id })).includes("cancelada"));
  const hist = (o: Row = {}) => invoiceHistory({ ...v, ...o } as any, logs.filter((l) => l.entityId === v.id) as any).map((h) => h.text);
  check("histórico: aberta, nota, enviada, paga, nessa ordem", JSON.stringify(hist({ status: "PAGO", paidAt: new Date("2026-12-24T00:00:00Z") })) === JSON.stringify([
    "Aberta em 14/12/2026", "Nota fiscal nº 1082 emitida em 14/12/2026",
    "Boleto e nota fiscal enviados por e-mail para contas@v.com.br em 14/12/2026", "Paga em 24/12/2026",
  ]), hist({ status: "PAGO", paidAt: new Date("2026-12-24T00:00:00Z") }));
  check("em aberto não mostra pagamento", hist().length === 3, hist());
  check("sem data de emissão não inventa a abertura", !hist({ issuedAt: null })[0].startsWith("Aberta"));
  // ── Link que abre sem login, PDF e envio pela cópia do e-mail ──
  const CHAVE = "4".repeat(50);
  contatos.push({ id: "h9", nome: "CLIENTE H", numeroDocumento: "780", situacao: "A" });
  companies.push({ id: "H", name: "Cliente H", tradeName: null, parentCompanyId: "azz", document: "780", blingContactId: "h9" });
  const antigo = `https://www.bling.com.br/relatorios/danfse.php?chaveAcesso=${CHAVE}`;
  invoices.push(
    inv({ id: "h1", clientCompanyId: "H", description: "Mensal H", amountCents: 7700, dueDate: D("2026-12-28"), externalId: "BLING:5010", invoiceUrl: antigo }),
    inv({ id: "h2", clientCompanyId: "H", description: "À mão", amountCents: 8800, dueDate: D("2026-12-28"), externalId: "BLING:5011", invoiceUrl: "https://drive/nota-h2" }),
  );
  contas.push(
    { id: 5010, situacao: 1, vencimento: "2026-12-28", valor: 77, contato: { id: "h9" }, numeroDocumento: "1100" },
    { id: 5011, situacao: 1, vencimento: "2026-12-28", valor: 88, contato: { id: "h9" }, numeroDocumento: "1101" },
  );
  notasExtra.push(
    { id: 100, situacao: 1, numero: "1100", valor: 77, dataEmissao: "2026-12-14", contato: { id: "h9" }, link: antigo },
    { id: 101, situacao: 1, numero: "1101", valor: 88, dataEmissao: "2026-12-14", contato: { id: "h9" }, link: "https://nfse/1101" },
  );
  const pdf = (id: number) => [{ id: `a${id}`, filename: `danfse_${id}.pdf` }, { id: `b${id}`, filename: "boleto.pdf" }];
  emails.push(
    { id: "e1", fromEmail: "do-not-reply@bling.com.br", toEmail: "financeiro@azz.com.br", ccEmail: null, sentAt: new Date("2026-12-14T13:00:00Z"), attachments: pdf(100) },
    { id: "e2", fromEmail: "do-not-reply@bling.com.br", toEmail: "contas@h.com.br", ccEmail: "financeiro@azz.com.br", sentAt: new Date("2026-12-14T14:07:00Z"), attachments: pdf(100) },
    { id: "e3", fromEmail: "golpe@x.com", toEmail: "contas@h.com.br", ccEmail: null, sentAt: new Date("2026-12-14T15:00:00Z"), attachments: pdf(100) },
  );
  await run();
  const h1 = () => byExt(5010);
  const envios = (id: string) => logs.filter((l) => l.entityId === id && l.action === "ENVIADO");
  check("link que pedia login vira consulta pública", h1().invoiceUrl === `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${CHAVE}` && h1().nfseId === "100" && h1().nfseNumber === "1100", h1());
  check("nota posta à mão não é trocada", byExt(5011).invoiceUrl === "https://drive/nota-h2" && !byExt(5011).nfseId, byExt(5011));
  check("envio sai da cópia do e-mail; teste interno e remetente estranho não", envios("h1").length === 1 && envios("h1")[0].meta.para === "contas@h.com.br" && envios("h1")[0].meta.conteudo === "BOLETO_E_NOTA", envios("h1"));
  await run();
  check("rodar de novo não repete o envio", envios("h1").length === 1);
  notasExtra.find((n) => n.id === 100)!.situacao = 3;
  const mortaSo = await run();
  check("nota cancelada sem outra no lugar vira aviso", JSON.stringify(mortaSo).includes("foi cancelada no Bling"));
  notasExtra.push({ id: 102, situacao: 1, numero: "1102", valor: 77, dataEmissao: "2026-12-15", contato: { id: "h9" }, link: "https://nfse/1102" });
  await run();
  check("nota nova entra no lugar da cancelada", h1().invoiceUrl === "https://nfse/1102" && h1().nfseId === "102", h1());
  const nn = JSON.stringify(invoices);
  await run();
  check("repetir não muda as notas", JSON.stringify(invoices) === nn);

  console.log(fails ? `\n${fails} FALHA(S)` : "\nTudo certo.");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
