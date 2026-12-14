/**
 * Sync Bling → GoHub. O Bling é a FONTE DA VERDADE do financeiro; o GoHub espelha.
 *
 * Quem chama:
 *   - "Pré-visualizar" (previewBling): calcula tudo e NÃO grava nada.
 *   - "Sincronizar agora" (runBlingSync, trigger "manual").
 *   - Cron (/api/cron/bling-sync): só quando a integração tem autoSync ligado.
 *
 * Regras (combinadas com o Diego, dez/2026):
 *
 * CADASTRO
 *   - O sync automático só VINCULA por CNPJ/CPF (Company.blingContactId) e
 *     preenche o documento que falta. Nunca cria nem renomeia cliente sozinho.
 *   - Criar cliente aqui (vindo do Bling) ou contato no Bling (vindo daqui) só
 *     pelos itens marcados na pré-visualização (createSelected).
 *   - CNPJ repetido (dois clientes no GoHub ou dois contatos no Bling) não é
 *     vinculado: vai pra lista de conflitos pra alguém decidir.
 *   - Só contatos do tipo "Cliente" no Bling são candidatos a virar cliente aqui.
 *
 * FINANCEIRO (contas a receber → ClientInvoice)
 *   - Só entram contas com vencimento a partir da data de corte
 *     (BlingIntegration.financeCutoff). Sem data de corte, não sincroniza.
 *   - Antes de criar, casa com a cobrança que já existe no GoHub:
 *       1) ID externo BLING:<id> (ou o formato antigo cr:<id>);
 *       2) ULTRA:<nº documento> — na migração o Nº Documento do Bling = fatura da Ultra;
 *       3) mesmo cliente + mesmo valor + vencimento a até 15 dias, sem outro ID do Bling.
 *     Mais de um candidato = não mexe, vai pra revisão.
 *   - Toda mudança de dinheiro passa por src/lib/invoice-ops.ts (mesma regra da
 *     tela e do MCP): baixa com data/valor do Bling, parcial fica ABERTO com
 *     saldo, cancelamento com motivo, tudo no FinanceLog como "Integração Bling".
 *   - A cobrança continua uma por conta do Bling. Se o cliente paga vários
 *     serviços no mesmo boleto (ClientService.billingGroup), ela guarda a
 *     divisão por serviço — só quando a soma bate no centavo; senão, revisão
 *     (regras em src/lib/invoice-split.ts).
 *   - O sync nunca ESTORNA sozinho. Baixa que só existe no GoHub (ex.: PIX
 *     baixado na tela antes do Bling) vai pra revisão.
 *
 * NOTA FISCAL: a AZZ emite NFS-e (serviço), então lê /nfse — não /nfe.
 */

import { prisma } from "./prisma";
import {
  agencyInvoiceScope,
  receivedCents,
  registerInvoicePayment,
  cancelInvoice,
  updateInvoice,
  setInvoiceSplit,
  withExternalIdLock,
  InvoiceOpError,
  type Actor,
} from "./invoice-ops";
import { syncNotasDoEmail } from "./bling-nota-email";
import { logFinance } from "./finance-log";
import {
  SPLIT_SERVICE_SELECT, billingUnits, matchUnit, unitToInvoiceData,
  type BillingUnit, type SplitItem, type SplitService,
} from "./invoice-split";
import {
  BLING_SITUACAO,
  blingUrl,
  nfseValida,
  notaPublicaUrl,
  notaSoComLogin,
  createContato,
  getBordero,
  getContaReceber,
  getNfse,
  getTipoClienteId,
  listContasReceber,
  listContatos,
  listContatosDoTipo,
  listNfse,
  onlyDigits,
  ymd,
  type BlingContaReceber,
  type BlingContato,
} from "./bling";

const ACTOR: Actor = { name: "Integração Bling" };
const SOURCE = "bling-sync";
const MATCH_WINDOW_DAYS = 15;
const MAX_REVIEW_ITEMS = 200;

// ── Helpers ─────────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Respiro entre chamadas de detalhe (rate limit do Bling ~3 req/s). */
async function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const r = await fn();
  await sleep(340);
  return r;
}

function slugify(s: string): string {
  return (
    s
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "")
      .slice(0, 40) || "cliente"
  );
}

async function uniqueSlug(name: string, blingId: string): Promise<string> {
  const base = slugify(name);
  const taken = await prisma.company.findUnique({ where: { slug: base }, select: { id: true } });
  return taken ? `${base}-${blingId}` : base;
}

function toCents(valor: unknown): number | null {
  const n = typeof valor === "string" ? Number(valor) : (valor as number);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

/** "YYYY-MM-DD" do Bling → meio-dia UTC (não muda de dia em nenhum fuso do BR). */
function parseBlingDate(d: string | undefined | null): Date | null {
  if (!d) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  if (!m || m[1] === "0000") return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brDate = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const daysBetween = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) / 86_400_000;

function situacaoNum(s: number | string | undefined): number | null {
  if (s == null || s === "") return null;
  const n = Number(s);
  if (Number.isFinite(n)) return n;
  const t = String(s).toLowerCase();
  if (/parcial/.test(t)) return BLING_SITUACAO.PARCIAL;
  if (/receb|pag|quit|baix/.test(t)) return BLING_SITUACAO.RECEBIDO;
  if (/cancel/.test(t)) return BLING_SITUACAO.CANCELADO;
  if (/devol/.test(t)) return BLING_SITUACAO.DEVOLVIDO;
  if (/abert/.test(t)) return BLING_SITUACAO.ABERTO;
  return null;
}

const SITUACOES_TRATADAS: number[] = Object.values(BLING_SITUACAO);

const SITUACAO_LABEL: Record<number, string> = {
  6: "devolvida em parte",
  7: "confirmada",
  1: "em aberto",
  2: "recebida",
  3: "parcialmente recebida",
  4: "devolvida",
  5: "cancelada",
};

// ═══════════════════════════════════════════════════════════════════════════
// 1) CADASTRO DE CLIENTES
// ═══════════════════════════════════════════════════════════════════════════

export interface ClientConflict {
  tipo: "CNPJ_REPETIDO_GOHUB" | "CNPJ_REPETIDO_BLING" | "CLIENTE_JA_VINCULADO_A_OUTRO";
  doc: string;
  nomes: string[];
}

export interface ClientPlan {
  /** Vínculos por CNPJ que o sync faz sozinho. */
  toLinkHere: { companyId: string; companyName: string; blingId: string; blingNome: string; doc: string; fillDoc: boolean }[];
  /** Já vinculado, só falta o documento aqui. */
  toFillDocHere: { companyId: string; companyName: string; doc: string }[];
  /** Candidatos — só criados se marcados na pré-visualização. */
  candidatesCreateHere: { blingId: string; nome: string; fantasia: string | null; doc: string | null }[];
  candidatesCreateInBling: { companyId: string; companyName: string; doc: string }[];
  conflicts: ClientConflict[];
  skippedNoDoc: { companyId: string; companyName: string }[];
  nonClientContacts: number;
  alreadyLinked: number;
  /** false = a conta do Bling não tem o tipo "Cliente" → ninguém é proposto pra criar aqui. */
  tipoClienteEncontrado: boolean;
}

async function planClientes(companyId: string): Promise<{ plan: ClientPlan; contatoById: Map<string, BlingContato> }> {
  const plan: ClientPlan = {
    toLinkHere: [],
    toFillDocHere: [],
    candidatesCreateHere: [],
    candidatesCreateInBling: [],
    conflicts: [],
    skippedNoDoc: [],
    nonClientContacts: 0,
    alreadyLinked: 0,
    tipoClienteEncontrado: false,
  };

  const subCompanies = await prisma.company.findMany({
    where: { parentCompanyId: companyId },
    select: { id: true, name: true, tradeName: true, document: true, blingContactId: true },
  });
  const label = (c: { name: string; tradeName: string | null }) => c.tradeName || c.name;

  const byBlingId = new Map<string, (typeof subCompanies)[number]>();
  const byDoc = new Map<string, (typeof subCompanies)[number][]>();
  for (const c of subCompanies) {
    if (c.blingContactId) byBlingId.set(c.blingContactId, c);
    const doc = onlyDigits(c.document);
    if (doc) byDoc.set(doc, [...(byDoc.get(doc) ?? []), c]);
  }
  const dupDocsHere = new Set<string>();
  for (const [doc, list] of byDoc) {
    if (list.length > 1) {
      dupDocsHere.add(doc);
      plan.conflicts.push({ tipo: "CNPJ_REPETIDO_GOHUB", doc, nomes: list.map(label) });
    }
  }

  const contatos = await listContatos(companyId);
  const contatoById = new Map(contatos.map((c) => [String(c.id), c]));

  // Quem é "Cliente" no Bling (só esses viram candidatos a cliente aqui).
  let clienteIds: Set<string> | null = null;
  try {
    const tipoId = await getTipoClienteId(companyId);
    if (tipoId) {
      clienteIds = new Set((await listContatosDoTipo(companyId, tipoId)).map((c) => String(c.id)));
      plan.tipoClienteEncontrado = true;
    }
  } catch (e: any) {
    console.warn("[bling-sync] tipos de contato indisponíveis:", e?.message);
  }

  // CNPJ repetido no Bling (ex.: CIMVAP com dois cadastros) → não vincula.
  const contatosByDoc = new Map<string, BlingContato[]>();
  for (const c of contatos) {
    const doc = onlyDigits(c.numeroDocumento);
    if (doc) contatosByDoc.set(doc, [...(contatosByDoc.get(doc) ?? []), c]);
  }
  const dupDocsBling = new Set<string>();
  for (const [doc, list] of contatosByDoc) {
    if (list.length > 1 && !list.some((c) => byBlingId.has(String(c.id)))) {
      dupDocsBling.add(doc);
      plan.conflicts.push({ tipo: "CNPJ_REPETIDO_BLING", doc, nomes: list.map((c) => `${c.nome ?? "?"} (Bling ${c.id})`) });
    }
  }

  const willLink = new Set<string>();
  for (const contato of contatos) {
    const blingId = String(contato.id);
    const doc = onlyDigits(contato.numeroDocumento);
    const nome = (contato.nome ?? "").trim() || `Contato ${blingId}`;

    const linked = byBlingId.get(blingId);
    if (linked) {
      plan.alreadyLinked++;
      if (!onlyDigits(linked.document) && doc) {
        plan.toFillDocHere.push({ companyId: linked.id, companyName: label(linked), doc });
      }
      continue;
    }

    if (doc && (dupDocsHere.has(doc) || dupDocsBling.has(doc))) continue; // já está nos conflitos

    const match = doc ? byDoc.get(doc)?.[0] : undefined;
    if (match) {
      if (match.blingContactId && match.blingContactId !== blingId) {
        plan.conflicts.push({
          tipo: "CLIENTE_JA_VINCULADO_A_OUTRO",
          doc,
          nomes: [label(match), `${nome} (Bling ${blingId})`],
        });
        continue;
      }
      if (willLink.has(match.id)) continue;
      plan.toLinkHere.push({
        companyId: match.id,
        companyName: label(match),
        blingId,
        blingNome: nome,
        doc,
        fillDoc: !onlyDigits(match.document),
      });
      willLink.add(match.id);
      continue;
    }

    const situacao = String(contato.situacao ?? "A").toUpperCase();
    const ativo = situacao === "A" || situacao === "";
    if (clienteIds?.has(blingId) && ativo) {
      plan.candidatesCreateHere.push({ blingId, nome, fantasia: contato.fantasia?.trim() || null, doc: doc || null });
    } else {
      plan.nonClientContacts++;
    }
  }

  for (const c of subCompanies) {
    if (c.blingContactId || willLink.has(c.id)) continue;
    const doc = onlyDigits(c.document);
    if (!doc) {
      plan.skippedNoDoc.push({ companyId: c.id, companyName: label(c) });
      continue;
    }
    if (dupDocsHere.has(doc) || dupDocsBling.has(doc) || contatosByDoc.has(doc)) continue;
    plan.candidatesCreateInBling.push({ companyId: c.id, companyName: label(c), doc });
  }

  return { plan, contatoById };
}

export interface ClientSyncResult {
  linked: number;
  docsFilled: number;
  conflicts: number;
  candidatesCreateHere: number;
  candidatesCreateInBling: number;
}

/** Sync automático de cadastro: só vincula e preenche documento. */
async function syncClientes(companyId: string): Promise<{ result: ClientSyncResult; plan: ClientPlan }> {
  const { plan } = await planClientes(companyId);
  for (const f of plan.toFillDocHere) {
    await prisma.company.update({ where: { id: f.companyId }, data: { document: f.doc } });
  }
  for (const l of plan.toLinkHere) {
    await prisma.company.update({
      where: { id: l.companyId },
      data: { blingContactId: l.blingId, ...(l.fillDoc ? { document: l.doc } : {}) },
    });
  }
  return {
    plan,
    result: {
      linked: plan.toLinkHere.length,
      docsFilled: plan.toFillDocHere.length,
      conflicts: plan.conflicts.length,
      candidatesCreateHere: plan.candidatesCreateHere.length,
      candidatesCreateInBling: plan.candidatesCreateInBling.length,
    },
  };
}

/**
 * Cria SÓ os cadastros marcados na pré-visualização. Recalcula o plano e só
 * aceita ids que ainda são candidatos (nada de criar o que já foi vinculado).
 */
export function createSelected(
  companyId: string,
  sel: { createHere?: string[]; createInBling?: string[] }
): Promise<{ createdHere: string[]; createdInBling: string[]; errors: string[] }> {
  return exclusive(companyId, async () => {
    const out = { createdHere: [] as string[], createdInBling: [] as string[], errors: [] as string[] };
    const { plan, contatoById } = await planClientes(companyId);

    const wantHere = new Set((sel.createHere ?? []).map(String));
    for (const c of plan.candidatesCreateHere.filter((x) => wantHere.has(x.blingId))) {
      try {
        const contato = contatoById.get(c.blingId);
        await prisma.company.create({
          data: {
            name: c.nome,
            // Convenção do Diego: o nome do dia a dia em tradeName, razão social em name.
            tradeName: c.fantasia,
            slug: await uniqueSlug(c.fantasia || c.nome, c.blingId),
            parentCompanyId: companyId,
            document: c.doc,
            blingContactId: c.blingId,
            email: contato?.email || null,
            phone: contato?.celular || contato?.telefone || null,
          },
        });
        out.createdHere.push(c.fantasia || c.nome);
      } catch (e: any) {
        out.errors.push(`${c.nome}: ${e?.message ?? "erro"}`);
      }
    }

    const wantBling = new Set((sel.createInBling ?? []).map(String));
    for (const c of plan.candidatesCreateInBling.filter((x) => wantBling.has(x.companyId))) {
      try {
        const local = await prisma.company.findUnique({
          where: { id: c.companyId },
          select: { name: true, email: true, phone: true },
        });
        if (!local) continue;
        const newId = await createContato(companyId, {
          nome: local.name,
          documento: c.doc,
          email: local.email ?? undefined,
          telefone: local.phone ?? undefined,
        });
        await prisma.company.update({ where: { id: c.companyId }, data: { blingContactId: String(newId) } });
        out.createdInBling.push(c.companyName);
        await sleep(340);
      } catch (e: any) {
        out.errors.push(`${c.companyName}: ${e?.message ?? "erro"}`);
      }
    }
    return out;
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 2) FINANCEIRO — contas a receber + NFS-e
// ═══════════════════════════════════════════════════════════════════════════

type InvRow = {
  id: string;
  clientCompanyId: string;
  description: string;
  amountCents: number;
  dueDate: Date;
  issuedAt: Date | null;
  status: string;
  paidCents: number | null;
  paidAt: Date | null;
  externalId: string | null;
  boletoUrl: string | null;
  invoiceUrl: string | null;
  nfseId: string | null;
  referenceMonth: string | null;
  saleId: string | null;
  clientServiceId: string | null;
  items: { clientServiceId: string | null; amountCents: number }[];
};

export interface PayInfo {
  /** Quanto receber AGORA no GoHub (diferença pro que já tem). */
  amountCents: number;
  paidAt: string; // ISO
  account: string | null;
}

export type FinanceAction =
  | {
      kind: "CRIAR";
      blingId: string;
      clientCompanyId: string;
      clientName: string;
      description: string;
      amountCents: number;
      dueDate: string;
      issuedAt: string | null;
      boletoUrl: string | null;
      clientServiceId: string | null;
      /** Divisão por serviço quando o boleto cobra vários (clientServiceId nulo). */
      items: SplitItem[];
      /** Se a conta já chegou paga no Bling, a baixa vem logo depois. */
      thenPay: PayInfo | null;
    }
  | {
      kind: "VINCULAR";
      invoiceId: string;
      blingId: string;
      clientName: string;
      description: string;
      amountCents: number;
      dueDate: string;
      por: "ULTRA_DOC" | "VALOR_VENCIMENTO";
      externalIdAntes: string | null;
    }
  | { kind: "BAIXAR"; invoiceId: string; blingId: string; clientName: string; description: string; pay: PayInfo }
  | { kind: "CANCELAR"; invoiceId: string; blingId: string; clientName: string; description: string; amountCents: number }
  | {
      kind: "ATUALIZAR";
      invoiceId: string;
      blingId: string;
      clientName: string;
      description: string;
      amountCents?: number;
      dueDate?: string;
      boletoUrl?: string;
      antes: { amountCents: number; dueDate: string };
    }
  | {
      /** Diz a que serviço(s) pertence uma cobrança que já existe no GoHub. */
      kind: "DIVIDIR";
      invoiceId: string;
      blingId: string;
      clientName: string;
      description: string;
      amountCents: number;
      clientServiceId: string | null;
      servico: string;
      items: SplitItem[];
    }
  | {
      kind: "NOTA";
      /** null = a cobrança nasce nesta mesma rodada (achar pelo blingId). */
      invoiceId: string | null;
      blingId: string | null;
      clientName: string;
      description: string;
      nfseNumero: string | null;
      nfseId: string;
      /** Emissão da nota (YYYY-MM-DD), pro histórico da fatura. */
      emissao: string;
      url: string;
      urlAntes: string | null;
    };

/** Cobrança que pode receber uma NFS-e: já existe no GoHub ou nasce nesta rodada. */
type NotaAlvo = {
  invoiceId: string | null;
  blingId: string | null;
  clientId: string;
  description: string;
  amountCents: number;
  due: Date;
  url: string | null;
  nfseId: string | null;
};

/** "001083" e "1083/1" → "1083" (o Bling põe a parcela depois da barra). */
function numeroNota(n: string | number | null | undefined): string {
  const t = String(n ?? "").trim().split("/")[0].trim();
  return /^\d+$/.test(t) ? t.replace(/^0+/, "") : "";
}

export interface ReviewItem {
  blingId?: string;
  cliente?: string;
  motivo: string;
}

export interface FinancePlan {
  cutoff: string;
  contasLidas: number;
  /** Data de emissão que faltava em cobrança já espelhada (só alimenta o histórico). */
  emissoes: { invoiceId: string; issuedAt: string }[];
  actions: FinanceAction[];
  review: ReviewItem[];
  semCliente: { blingContatoId: string; nome: string; contas: number; totalCents: number }[];
  jaIguais: number;
  /** Amostra crua da API pra conferir os nomes dos campos no 1º uso. */
  amostra?: { contaLista?: unknown; contaDetalhe?: unknown; bordero?: unknown; nfseLista?: unknown };
}

/** Recebido segundo o Bling: soma dos borderôs (data = o mais recente). */
async function blingPayment(
  companyId: string,
  conta: BlingContaReceber,
  amostra?: FinancePlan["amostra"]
): Promise<{ receivedCents: number | null; paidAt: Date | null; account: string | null }> {
  let total = 0;
  let found = false;
  let last: Date | null = null;
  let account: string | null = null;
  for (const b of conta.borderos ?? []) {
    const id = typeof b === "object" ? b?.id : b;
    if (id == null) continue;
    const bord = await throttled(() => getBordero(companyId, id));
    if (amostra && !amostra.bordero) amostra.bordero = bord;
    if (!bord) continue;
    for (const p of bord.pagamentos ?? []) {
      // Pagamento de outra conta no mesmo borderô (recebimento em lote) fica de fora.
      if (p.numeroDocumento && conta.numeroDocumento && p.numeroDocumento !== conta.numeroDocumento) continue;
      if (p.contato?.id != null && conta.contato?.id != null && String(p.contato.id) !== String(conta.contato.id)) continue;
      const v = toCents(p.valorPago);
      if (v != null) {
        total += v;
        found = true;
      }
    }
    const d = parseBlingDate(bord.data);
    if (d && (!last || d > last)) last = d;
    account = bord.portador?.descricao ?? account;
  }
  if (!found) {
    // Sem borderô legível: usa valor − saldo.
    const valor = toCents(conta.valor);
    const saldo = toCents(conta.saldo);
    if (valor != null && saldo != null) {
      total = Math.max(0, valor - saldo);
      found = true;
    }
  }
  return {
    receivedCents: found ? total : null,
    paidAt: last ?? parseBlingDate(conta.dataPagamento),
    account: account ?? conta.portador?.descricao ?? null,
  };
}

async function planFinanceiro(companyId: string, cutoff: Date, withSample: boolean): Promise<FinancePlan> {
  const plan: FinancePlan = {
    cutoff: cutoff.toISOString().slice(0, 10), // gravado em UTC: no fuso daqui viraria a véspera
    contasLidas: 0,
    emissoes: [],
    actions: [],
    review: [],
    semCliente: [],
    jaIguais: 0,
    ...(withSample ? { amostra: {} } : {}),
  };
  const review = (r: ReviewItem) => {
    if (plan.review.length < MAX_REVIEW_ITEMS) plan.review.push(r);
  };

  // Clientes vinculados (blingContactId → cliente do GoHub)
  const clients = await prisma.company.findMany({
    where: { parentCompanyId: companyId, blingContactId: { not: null } },
    select: { id: true, name: true, tradeName: true, blingContactId: true },
  });
  const clientByBling = new Map(clients.map((c) => [c.blingContactId!, c]));
  const clientById = new Map(clients.map((c) => [c.id, c]));
  const clientName = (id: string) => {
    const c = clientById.get(id);
    return c ? c.tradeName || c.name : "?";
  };

  // Cobranças do GoHub na carteira, a partir de (corte − janela) pra casar vencimento.
  const windowStart = new Date(cutoff.getTime() - MATCH_WINDOW_DAYS * 86_400_000);
  const invoices: InvRow[] = await prisma.clientInvoice.findMany({
    where: {
      AND: [
        agencyInvoiceScope(companyId),
        { OR: [{ dueDate: { gte: windowStart } }, { externalId: { startsWith: "BLING:" } }, { externalId: { startsWith: "cr:" } }] },
      ],
    },
    select: {
      id: true, clientCompanyId: true, description: true, amountCents: true, dueDate: true, issuedAt: true, status: true,
      paidCents: true, paidAt: true, externalId: true, boletoUrl: true, invoiceUrl: true, nfseId: true,
      referenceMonth: true, saleId: true, clientServiceId: true, items: { select: { clientServiceId: true, amountCents: true } },
    },
  });
  const byExt = new Map<string, InvRow>();
  for (const i of invoices) if (i.externalId) byExt.set(i.externalId, i);
  const claimed = new Set<string>(); // cobranças já usadas por outra conta nesta rodada

  // Contratos recorrentes ativos: amarram a cobrança ao(s) serviço(s) que ela
  // paga, e o "Faturar" do GoHub não lança de novo na mesma competência.
  const clientIds = clients.map((c) => c.id);
  const services: SplitService[] = await prisma.clientService.findMany({
    where: { clientCompanyId: { in: clientIds }, isRecurring: true, status: "ATIVO" },
    select: SPLIT_SERVICE_SELECT,
  });
  // Serviço ignorado no mês (cortesia, combinado à parte) não entra na soma do boleto.
  const skips = await prisma.billingSkip.findMany({
    where: { clientServiceId: { in: services.map((s) => s.id) } },
    select: { clientServiceId: true, month: true },
  });
  const skipped = new Set(skips.map((s) => `${s.clientServiceId}|${s.month}`));

  const contas = (await listContasReceber(companyId, cutoff)).filter((c) => {
    const v = parseBlingDate(c.vencimento);
    return !v || v >= cutoff; // defensivo: o filtro da API pode não ser respeitado
  });
  plan.contasLidas = contas.length;
  if (plan.amostra) plan.amostra.contaLista = contas[0] ?? null;

  // Nº do documento de cada conta: quando a nota sai pelo Bling, é o nº dela.
  const docByBling = new Map<string, string>();
  const semCliente = new Map<string, FinancePlan["semCliente"][number]>();
  const seenExt = new Set<string>();

  // ── Serviços: boletos esperados × cobranças do mês ──
  const invoiceMonth = (i: InvRow) => i.referenceMonth ?? ymd(i.dueDate).slice(0, 7);
  // Cancelada nesta rodada libera o serviço: a conta refeita no Bling entra no lugar.
  const canceladas = new Set(
    contas.filter((c) => situacaoNum(c.situacao) === BLING_SITUACAO.CANCELADO).flatMap((c) => [`BLING:${c.id}`, `cr:${c.id}`])
  );
  // Quem cobra o quê em cada mês: "cliente|mês" → cobrança → serviços.
  const cover = new Map<string, Map<string, string[]>>();
  const setCover = (clientId: string, month: string, owner: string, serviceIds: string[]) => {
    const key = `${clientId}|${month}`;
    if (!cover.has(key)) cover.set(key, new Map());
    cover.get(key)!.set(owner, serviceIds);
  };
  const coveredServices = (clientId: string, month: string, exceptOwner?: string) => {
    const out = new Set<string>();
    for (const [owner, ids] of cover.get(`${clientId}|${month}`) ?? []) if (owner !== exceptOwner) ids.forEach((id) => out.add(id));
    return out;
  };
  for (const i of invoices) {
    if (i.status === "CANCELADO" || (i.externalId && canceladas.has(i.externalId) && receivedCents(i) === 0)) continue;
    const ids = i.items.length ? i.items.flatMap((x) => x.clientServiceId ?? []) : i.clientServiceId ? [i.clientServiceId] : [];
    if (ids.length) setCover(i.clientCompanyId, invoiceMonth(i), i.id, ids);
  }
  const unitsCache = new Map<string, BillingUnit[]>();
  const unitsOf = (clientId: string, month: string) => {
    const key = `${clientId}|${month}`;
    let u = unitsCache.get(key);
    if (!u) {
      u = billingUnits(services.filter((s) => s.clientCompanyId === clientId && !skipped.has(`${s.id}|${month}`)), month);
      unitsCache.set(key, u);
    }
    return u;
  };
  // Contas que ficaram sem serviço — revisadas no fim, quando já se sabe quais
  // boletos do cliente foram encontrados.
  const semServico: { blingId: string; clientId: string; month: string; valorCents: number; venc: Date }[] = [];

  for (const listed of contas) {
    const actionsAtStart = plan.actions.length;
    const reviewAtStart = plan.review.length;
    const blingId = String(listed.id);
    const ext = `BLING:${blingId}`;
    seenExt.add(ext);
    const sit = situacaoNum(listed.situacao);
    const contatoId = listed.contato?.id != null ? String(listed.contato.id) : null;
    const client = contatoId ? clientByBling.get(contatoId) : undefined;

    if (!client) {
      const key = contatoId ?? "?";
      const s = semCliente.get(key) ?? { blingContatoId: key, nome: listed.contato?.nome ?? "?", contas: 0, totalCents: 0 };
      s.contas++;
      s.totalCents += toCents(listed.valor) ?? 0;
      semCliente.set(key, s);
      continue;
    }
    const cName = client.tradeName || client.name;

    let inv = byExt.get(ext) ?? byExt.get(`cr:${blingId}`) ?? null;
    let conta: BlingContaReceber = listed;
    const needDetail =
      !inv ||
      sit === BLING_SITUACAO.PARCIAL ||
      (sit === BLING_SITUACAO.RECEBIDO && inv.status !== "PAGO") ||
      (!inv.boletoUrl && sit === BLING_SITUACAO.ABERTO);
    if (needDetail) {
      const det = await throttled(() => getContaReceber(companyId, blingId));
      if (det) conta = { ...listed, ...det };
      if (plan.amostra && !plan.amostra.contaDetalhe) plan.amostra.contaDetalhe = det;
    }
    if (needDetail || conta.numeroDocumento) docByBling.set(blingId, conta.numeroDocumento ?? "");

    if (sit != null && !SITUACOES_TRATADAS.includes(sit)) {
      review({ blingId, cliente: cName, motivo: `Conta com situação "${SITUACAO_LABEL[sit] ?? sit}" no Bling — o espelho não trata esse caso. Conferir à mão.` });
      continue;
    }

    const valorCents = toCents(conta.valor);
    const venc = parseBlingDate(conta.vencimento);
    if (valorCents == null || !venc) {
      review({ blingId, cliente: cName, motivo: "Conta do Bling sem valor ou vencimento legível." });
      continue;
    }
    const description = (conta.historico ?? "").trim() || `Cobrança Bling #${blingId}`;
    const boleto = blingUrl(conta.linkBoleto);

    // ── Casar com cobrança existente ──
    if (!inv) {
      const doc = (conta.numeroDocumento ?? "").trim();
      const byUltra = doc ? byExt.get(`ULTRA:${doc}`) : undefined;
      if (byUltra && byUltra.clientCompanyId === client.id && !claimed.has(byUltra.id)) {
        inv = byUltra;
        plan.actions.push({
          kind: "VINCULAR", invoiceId: inv.id, blingId, clientName: cName, description: inv.description,
          amountCents: inv.amountCents, dueDate: ymd(inv.dueDate), por: "ULTRA_DOC", externalIdAntes: inv.externalId,
        });
      } else {
        const cands = invoices.filter(
          (i) =>
            i.clientCompanyId === client.id &&
            !claimed.has(i.id) &&
            i.status !== "CANCELADO" &&
            !(i.externalId ?? "").startsWith("BLING:") &&
            !(i.externalId ?? "").startsWith("cr:") &&
            i.amountCents === valorCents &&
            daysBetween(i.dueDate, venc) <= MATCH_WINDOW_DAYS
        );
        if (cands.length > 1) {
          review({
            blingId, cliente: cName,
            motivo: `${cands.length} cobranças de ${brl(valorCents)} perto de ${brDate(venc)} no GoHub — não dá pra saber qual é a do Bling. Ligue a certa com o ID externo ${ext}.`,
          });
          cands.forEach((c) => claimed.add(c.id));
          continue;
        }
        if (cands.length === 1) {
          inv = cands[0];
          plan.actions.push({
            kind: "VINCULAR", invoiceId: inv.id, blingId, clientName: cName, description: inv.description,
            amountCents: inv.amountCents, dueDate: ymd(inv.dueDate), por: "VALOR_VENCIMENTO", externalIdAntes: inv.externalId,
          });
        }
      }
    }

    // ── Não existe no GoHub → criar ──
    if (!inv) {
      if (sit === BLING_SITUACAO.CANCELADO || sit === BLING_SITUACAO.DEVOLVIDO) continue; // nada a espelhar
      let thenPay: PayInfo | null = null;
      if (sit === BLING_SITUACAO.RECEBIDO || sit === BLING_SITUACAO.PARCIAL) {
        const p = await blingPayment(companyId, conta, plan.amostra);
        if (p.receivedCents && p.paidAt) {
          thenPay = { amountCents: p.receivedCents, paidAt: p.paidAt.toISOString(), account: p.account };
        } else {
          review({ blingId, cliente: cName, motivo: `Conta ${SITUACAO_LABEL[sit]} no Bling, mas sem data/valor do recebimento legível — será criada em aberto.` });
        }
      }
      const emissaoNova = parseBlingDate(conta.dataEmissao);
      const month = ymd(venc).slice(0, 7);
      const unit = matchUnit(unitsOf(client.id, month), valorCents, coveredServices(client.id, month));
      if (unit) setCover(client.id, month, ext, unit.serviceIds);
      else semServico.push({ blingId, clientId: client.id, month, valorCents, venc });
      plan.actions.push({
        kind: "CRIAR", blingId, clientCompanyId: client.id, clientName: cName, description,
        amountCents: valorCents, dueDate: ymd(venc), issuedAt: emissaoNova ? ymd(emissaoNova) : null, boletoUrl: boleto,
        ...(unit ? unitToInvoiceData(unit) : { clientServiceId: null, items: [] }), thenPay,
      });
      continue;
    }
    claimed.add(inv.id);
    const emissao = parseBlingDate(conta.dataEmissao);
    if (emissao && !inv.issuedAt) plan.emissoes.push({ invoiceId: inv.id, issuedAt: ymd(emissao) });

    // ── Existe → comparar ──
    const gotReceived = receivedCents(inv);
    let finalCents = inv.amountCents; // valor depois deste sync

    if (sit === BLING_SITUACAO.CANCELADO) {
      if (inv.status === "CANCELADO") { plan.jaIguais++; continue; }
      if (gotReceived > 0) {
        review({ blingId, cliente: cName, motivo: `Cancelada no Bling, mas o GoHub tem ${brl(gotReceived)} recebido em "${inv.description}". Conferir.` });
      } else {
        plan.actions.push({ kind: "CANCELAR", invoiceId: inv.id, blingId, clientName: cName, description: inv.description, amountCents: inv.amountCents });
      }
      continue;
    }
    if (sit === BLING_SITUACAO.DEVOLVIDO) {
      review({ blingId, cliente: cName, motivo: `Conta devolvida no Bling ("${inv.description}"). Conferir o que fazer no GoHub.` });
      continue;
    }
    if (inv.status === "CANCELADO") {
      review({ blingId, cliente: cName, motivo: `Cancelada no GoHub, mas ${SITUACAO_LABEL[sit ?? 1] ?? "ativa"} no Bling ("${inv.description}", ${brl(valorCents)}).` });
      continue;
    }

    if (sit === BLING_SITUACAO.RECEBIDO || sit === BLING_SITUACAO.PARCIAL) {
      const p = await blingPayment(companyId, conta, plan.amostra);
      const blingRec = p.receivedCents ?? (sit === BLING_SITUACAO.RECEBIDO ? valorCents : null);
      if (blingRec == null) {
        review({ blingId, cliente: cName, motivo: `Parcialmente recebida no Bling, mas o valor recebido não veio legível.` });
      } else if (blingRec > gotReceived) {
        if (!p.paidAt) {
          review({ blingId, cliente: cName, motivo: `Recebida no Bling (${brl(blingRec)}) sem data do recebimento legível — baixe à mão.` });
        } else {
          plan.actions.push({
            kind: "BAIXAR", invoiceId: inv.id, blingId, clientName: cName, description: inv.description,
            pay: { amountCents: blingRec - gotReceived, paidAt: p.paidAt.toISOString(), account: p.account },
          });
          if (sit === BLING_SITUACAO.RECEBIDO && blingRec < inv.amountCents) {
            review({ blingId, cliente: cName, motivo: `Bling quitou "${inv.description}" com ${brl(blingRec)} de ${brl(inv.amountCents)} (desconto?). No GoHub fica saldo aberto — ajuste o valor se a diferença foi perdoada.` });
          }
        }
      } else if (blingRec < gotReceived) {
        review({ blingId, cliente: cName, motivo: `GoHub tem ${brl(gotReceived)} recebido em "${inv.description}", o Bling só ${brl(blingRec)}. Falta baixar no Bling?` });
      }
    } else if (sit === BLING_SITUACAO.ABERTO && gotReceived > 0) {
      review({ blingId, cliente: cName, motivo: `GoHub tem ${brl(gotReceived)} recebido em "${inv.description}" (${brDate(inv.dueDate)}), mas está em aberto no Bling. Falta baixar no Bling?` });
    }

    // Valor / vencimento / boleto (só cobrança em aberto e sem recebimento)
    if (inv.status === "ABERTO" && gotReceived === 0 && sit === BLING_SITUACAO.ABERTO) {
      const upd: Extract<FinanceAction, { kind: "ATUALIZAR" }> = {
        kind: "ATUALIZAR", invoiceId: inv.id, blingId, clientName: cName, description: inv.description,
        antes: { amountCents: inv.amountCents, dueDate: ymd(inv.dueDate) },
      };
      if (valorCents !== inv.amountCents) upd.amountCents = valorCents;
      if (ymd(venc) !== ymd(inv.dueDate)) upd.dueDate = ymd(venc);
      if (boleto && boleto !== inv.boletoUrl) upd.boletoUrl = boleto;
      if (upd.amountCents !== undefined || upd.dueDate !== undefined || upd.boletoUrl !== undefined) plan.actions.push(upd);
      if (upd.amountCents !== undefined) finalCents = upd.amountCents;
    }

    // Serviço(s) que a cobrança paga. Depois de definida, a divisão fica
    // congelada; só é refeita se o valor da cobrança mudou no Bling. Cobrança
    // aberta ligada a um serviço que depois foi repartido num grupo também é
    // refeita (a paga fica como está: é histórico). Parcela de venda da esteira
    // só é dividida por um grupo de serviços: o valor de um serviço sozinho pode
    // ser coincidência, e a venda já diz do que se trata.
    const month = invoiceMonth(inv);
    const linked = inv.clientServiceId ? services.find((s) => s.id === inv!.clientServiceId) : undefined;
    const temItens = inv.items.length > 0;
    const refazer =
      (!temItens && !inv.clientServiceId) ||
      (temItens && finalCents !== inv.amountCents) ||
      (!temItens && !!linked?.billingGroup && linked.amountCents !== finalCents && inv.status === "ABERTO" && gotReceived === 0);
    if (refazer) {
      const match = matchUnit(unitsOf(client.id, month), finalCents, coveredServices(client.id, month, inv.id));
      const unit = inv.saleId && match?.serviceIds.length === 1 ? null : match;
      if (unit) {
        setCover(client.id, month, inv.id, unit.serviceIds);
        plan.actions.push({
          kind: "DIVIDIR", invoiceId: inv.id, blingId, clientName: cName, description: inv.description, amountCents: finalCents,
          servico: unit.items.map((i) => i.label).join(" + "), ...unitToInvoiceData(unit),
        });
      } else {
        if (temItens) setCover(client.id, month, inv.id, []);
        semServico.push({ blingId, clientId: client.id, month, valorCents: finalCents, venc });
      }
    }

    if (plan.actions.length === actionsAtStart && plan.review.length === reviewAtStart) plan.jaIguais++;
  }

  // Ligadas ao Bling no GoHub mas que não vieram na listagem (excluídas lá?)
  for (const i of invoices) {
    if (!i.externalId?.startsWith("BLING:") || seenExt.has(i.externalId)) continue;
    if (i.dueDate < cutoff || i.status === "CANCELADO") continue;
    review({
      blingId: i.externalId.slice(6),
      cliente: clientName(i.clientCompanyId),
      motivo: `"${i.description}" (${brl(i.amountCents)}, ${brDate(i.dueDate)}) está ligada ao Bling, mas a conta não veio do Bling. Excluída lá?`,
    });
  }

  // Boleto com vários serviços que não apareceu com o valor esperado. Conta
  // avulsa de quem já tem todos os boletos do mês no lugar não entra aqui.
  for (const s of semServico) {
    const covered = coveredServices(s.clientId, s.month);
    const grupos = unitsOf(s.clientId, s.month).filter((u) => u.serviceIds.length > 1);
    const jaCobrado = grupos.some((u) => u.amountCents === s.valorCents && u.serviceIds.some((id) => covered.has(id)));
    const faltando = grupos.filter((u) => !u.serviceIds.every((id) => covered.has(id)));
    if (!jaCobrado && faltando.length === 0) continue;
    review({
      blingId: s.blingId,
      cliente: clientName(s.clientId),
      motivo: jaCobrado
        ? `Conta de ${brl(s.valorCents)} (${brDate(s.venc)}) ficou sem divisão por serviço: os serviços dela já têm outra cobrança no mês. Pode ser cobrança repetida.`
        : `Conta de ${brl(s.valorCents)} (${brDate(s.venc)}) ficou sem divisão por serviço: não bate com ${faltando
            .map((u) => `"${u.group}" (${u.items.map((i) => i.label).join(" + ")} = ${brl(u.amountCents)})`)
            .join(" nem ")}. Acerte os valores em Serviços contratados do cliente.`,
    });
  }

  plan.semCliente = [...semCliente.values()].sort((a, b) => b.totalCents - a.totalCents);

  // ── NFS-e → link da nota na cobrança (inclusive a que nasce nesta rodada) ──
  // Cobranças que já têm nota também concorrem: é o que impede a nota de
  // dezembro de cair na mensalidade de janeiro, que tem o mesmo valor.
  try {
    const nfseSince = new Date(cutoff.getTime() - 45 * 86_400_000);
    const notas = await listNfse(companyId, nfseSince);
    if (plan.amostra) plan.amostra.nfseLista = notas[0] ?? null;

    const canceladasAgora = new Set(plan.actions.flatMap((a) => (a.kind === "CANCELAR" ? [a.invoiceId] : [])));
    const ajustes = new Map(plan.actions.flatMap((a) => (a.kind === "ATUALIZAR" ? [[a.invoiceId, a] as const] : [])));
    const ligadas = new Map(plan.actions.flatMap((a) => (a.kind === "VINCULAR" ? [[a.invoiceId, a.blingId] as const] : [])));
    const alvos: NotaAlvo[] = [];
    for (const i of invoices) {
      if (i.status === "CANCELADO" || canceladasAgora.has(i.id)) continue;
      const aj = ajustes.get(i.id);
      const ext = i.externalId ?? "";
      alvos.push({
        invoiceId: i.id,
        blingId: ligadas.get(i.id) ?? (ext.startsWith("BLING:") ? ext.slice(6) : ext.startsWith("cr:") ? ext.slice(3) : null),
        clientId: i.clientCompanyId,
        description: i.description,
        amountCents: aj?.amountCents ?? i.amountCents,
        due: aj?.dueDate ? parseBlingDate(aj.dueDate)! : i.dueDate,
        url: i.invoiceUrl,
        nfseId: i.nfseId ?? null,
      });
    }
    for (const a of plan.actions) {
      if (a.kind !== "CRIAR") continue;
      alvos.push({
        invoiceId: null, blingId: a.blingId, clientId: a.clientCompanyId, description: a.description,
        amountCents: a.amountCents, due: parseBlingDate(a.dueDate)!, url: null, nfseId: null,
      });
    }
    const docDe = async (t: NotaAlvo): Promise<string> => {
      if (!t.blingId) return "";
      if (!docByBling.has(t.blingId)) {
        const det = await throttled(() => getContaReceber(companyId, t.blingId!));
        docByBling.set(t.blingId, det?.numeroDocumento ?? "");
      }
      return numeroNota(docByBling.get(t.blingId));
    };

    const validas = notas.flatMap((nf) => {
      const cid = nf.contato?.id != null ? String(nf.contato.id) : null;
      const client = cid ? clientByBling.get(cid) : undefined;
      const valor = toCents(nf.valor);
      const emissao = parseBlingDate(nf.dataEmissao);
      return nfseValida(nf.situacao) && client && valor != null && emissao
        ? [{ nf, client, valor, emissao, numero: numeroNota(nf.numero) }]
        : [];
    });
    validas.sort((a, b) => a.emissao.getTime() - b.emissao.getTime() || Number(a.numero) - Number(b.numero));
    const usados = new Set<NotaAlvo>();
    const notasMortas = new Set(notas.filter((nf) => !nfseValida(nf.situacao)).map((nf) => String(nf.id)));

    for (const { nf, client, valor, emissao, numero } of validas) {
      const cName = client.tradeName || client.name;
      const perto = alvos.filter(
        (t) =>
          !usados.has(t) &&
          t.clientId === client.id &&
          t.amountCents === valor &&
          t.due.getTime() >= emissao.getTime() - 10 * 86_400_000 &&
          t.due.getTime() <= emissao.getTime() + 60 * 86_400_000
      );
      if (perto.length === 0) continue;

      // 1º a nota (ou o link) que já está na cobrança; 2º o nº da nota na conta do Bling;
      // 3º o vencimento mais próximo da emissão, fora as contas de outra nota.
      let url = notaPublicaUrl(nf.linkPDF || nf.link || nf.linkNFSe);
      let alvo = perto.find((t) => t.nfseId === String(nf.id)) ?? (url ? perto.find((t) => notaPublicaUrl(t.url) === url) : undefined);
      if (!alvo) {
        const outras = new Set(validas.filter((v) => v.client.id === client.id && v.numero !== numero).map((v) => v.numero));
        const docs = new Map<NotaAlvo, string>();
        // Uma candidata só: basta o nº que já foi lido (evita consulta à toa no Bling).
        for (const t of perto) docs.set(t, perto.length > 1 ? await docDe(t) : numeroNota(docByBling.get(t.blingId ?? "")));
        alvo = numero ? perto.find((t) => docs.get(t) === numero) : undefined;
        if (!alvo) {
          const livres = perto
            .filter((t) => !docs.get(t) || !outras.has(docs.get(t)!))
            .sort((a, b) => daysBetween(a.due, emissao) - daysBetween(b.due, emissao));
          if (livres.length > 1 && daysBetween(livres[0].due, livres[1].due) <= 5) {
            if (livres.some((t) => !t.url)) {
              review({
                cliente: cName,
                motivo: `NFS-e ${nf.numero ?? "?"} de ${brl(valor)}: há ${livres.length} cobranças iguais com vencimento próximo. Ponha o nº da nota em "Nº documento" da conta certa no Bling.`,
              });
            }
            continue;
          }
          alvo = livres[0];
        }
      }
      if (!alvo) continue;
      usados.add(alvo);
      if (alvo.nfseId === String(nf.id)) continue; // já ligada
      // Link que alguém pôs à mão fica. O que veio do Bling é completado, e o
      // que só abria com login no Bling é trocado pelo público.
      // Nota cancelada no Bling dá lugar à que foi emitida no lugar dela.
      const trocavel = notaSoComLogin(alvo.url) || (!!alvo.nfseId && notasMortas.has(alvo.nfseId));
      if (alvo.url && alvo.url !== url && !trocavel) continue;
      if (!url) {
        const det = await throttled(() => getNfse(companyId, nf.id));
        url = notaPublicaUrl(det?.linkPDF || det?.link || det?.linkNFSe);
      }
      if (!url) {
        review({ cliente: cName, motivo: `NFS-e ${nf.numero ?? "?"} veio do Bling sem link pra abrir. Anexe à mão na cobrança.` });
        continue;
      }
      plan.actions.push({
        kind: "NOTA", invoiceId: alvo.invoiceId, blingId: alvo.blingId, clientName: cName,
        description: alvo.description, nfseId: String(nf.id), nfseNumero: numero || null, emissao: ymd(emissao), url, urlAntes: alvo.url,
      });
    }
    for (const t of alvos) {
      if (t.nfseId && notasMortas.has(t.nfseId) && !usados.has(t)) {
        review({ cliente: clientName(t.clientId), motivo: `A nota ligada a "${t.description}" (${brl(t.amountCents)}) foi cancelada no Bling, mas ainda aparece na cobrança. Confira se saiu outra no lugar.` });
      }
    }
  } catch (e: any) {
    review({ motivo: `NFS-e não lida (${e?.message?.slice(0, 120) ?? "erro"}). Confira se o app do Bling tem permissão de Notas de Serviço.` });
  }

  return plan;
}

export interface FinanceSyncResult {
  criadas: number;
  vinculadas: number;
  baixadas: number;
  canceladas: number;
  atualizadas: number;
  divididas: number;
  notas: number;
  jaIguais: number;
  semCliente: number;
  revisar: number;
  erros: string[];
}

async function executeFinance(companyId: string, plan: FinancePlan): Promise<FinanceSyncResult> {
  const r: FinanceSyncResult = {
    criadas: 0, vinculadas: 0, baixadas: 0, canceladas: 0, atualizadas: 0, divididas: 0, notas: 0,
    jaIguais: plan.jaIguais, semCliente: plan.semCliente.reduce((n, s) => n + s.contas, 0),
    revisar: plan.review.length, erros: [],
  };

  const pay = async (invoiceId: string, p: PayInfo, blingId: string) => {
    await registerInvoicePayment({
      agencyId: companyId,
      invoiceId,
      amountCents: p.amountCents,
      paidAt: new Date(p.paidAt),
      method: null,
      account: p.account,
      note: `Baixa vinda do Bling (conta ${blingId}).`,
      actor: ACTOR,
      source: SOURCE,
    });
    r.baixadas++;
  };

  for (const e of plan.emissoes) {
    try {
      await prisma.clientInvoice.updateMany({ where: { id: e.invoiceId, issuedAt: null }, data: { issuedAt: parseBlingDate(e.issuedAt) } });
    } catch (err: any) {
      r.erros.push(`EMISSAO · ${e.invoiceId}: ${err?.message ?? "erro"}`.slice(0, 400));
    }
  }

  const criadas = new Map<string, string>(); // conta do Bling → cobrança criada agora
  for (const a of plan.actions) {
    try {
      switch (a.kind) {
        case "VINCULAR": {
          await updateInvoice({
            agencyId: companyId, invoiceId: a.invoiceId, externalId: `BLING:${a.blingId}`,
            reason: a.externalIdAntes
              ? `Ligada à conta ${a.blingId} do Bling (antes ${a.externalIdAntes}).`
              : `Ligada à conta ${a.blingId} do Bling (mesmo valor e vencimento próximo).`,
            actor: ACTOR, source: SOURCE,
          });
          r.vinculadas++;
          break;
        }
        case "CRIAR": {
          const ext = `BLING:${a.blingId}`;
          const due = parseBlingDate(a.dueDate)!;
          const created = await withExternalIdLock(companyId, ext, null, (tx) =>
            tx.clientInvoice.create({
              data: {
                clientCompanyId: a.clientCompanyId,
                clientServiceId: a.clientServiceId,
                description: a.description,
                // Convenção do GoHub: competência = mês do vencimento.
                referenceMonth: a.dueDate.slice(0, 7),
                amountCents: a.amountCents,
                dueDate: due,
                issuedAt: a.issuedAt ? parseBlingDate(a.issuedAt) : null,
                status: "ABERTO",
                boletoUrl: a.boletoUrl,
                externalId: ext,
                provider: "bling",
                ...(a.items.length > 0 ? { items: { create: a.items.map((i, order) => ({ ...i, order })) } } : {}),
              },
              select: { id: true },
            })
          );
          r.criadas++;
          criadas.set(a.blingId, created.id);
          await logFinance({
            companyId,
            clientCompanyId: a.clientCompanyId,
            entity: "COBRANCA",
            entityId: created.id,
            action: "FATURADO",
            description: `Importada do Bling (conta ${a.blingId}).`,
            meta: { descricao: a.description, valorCents: a.amountCents, vencimento: a.dueDate, externalId: ext, origem: SOURCE },
            session: { user: { name: ACTOR.name } },
          });
          if (a.thenPay) await pay(created.id, a.thenPay, a.blingId);
          break;
        }
        case "BAIXAR": {
          await pay(a.invoiceId, a.pay, a.blingId);
          break;
        }
        case "CANCELAR": {
          await cancelInvoice({ agencyId: companyId, invoiceId: a.invoiceId, reason: `Cancelada no Bling (conta ${a.blingId}).`, actor: ACTOR, source: SOURCE });
          r.canceladas++;
          break;
        }
        case "ATUALIZAR": {
          if (a.amountCents !== undefined || a.dueDate !== undefined) {
            await updateInvoice({
              agencyId: companyId, invoiceId: a.invoiceId,
              amountCents: a.amountCents,
              dueDate: a.dueDate ? parseBlingDate(a.dueDate)! : undefined,
              reason: `Ajustada conforme o Bling (conta ${a.blingId}).`,
              actor: ACTOR, source: SOURCE,
            });
          }
          if (a.boletoUrl) {
            await prisma.clientInvoice.update({ where: { id: a.invoiceId }, data: { boletoUrl: a.boletoUrl } });
          }
          r.atualizadas++;
          break;
        }
        case "DIVIDIR": {
          await setInvoiceSplit({
            agencyId: companyId, invoiceId: a.invoiceId, clientServiceId: a.clientServiceId, items: a.items,
            reason: `Ligada ao serviço pelo valor da conta ${a.blingId} do Bling: ${a.servico}.`,
            actor: ACTOR, source: SOURCE,
          });
          r.divididas++;
          break;
        }
        case "NOTA": {
          // Só grava se o link ainda for o que o plano leu (não troca o que alguém pôs à mão).
          const invoiceId = a.invoiceId ?? (a.blingId ? criadas.get(a.blingId) : undefined);
          if (!invoiceId) break; // a criação falhou e já está nos erros
          const u = await prisma.clientInvoice.updateMany({
            where: { id: invoiceId, invoiceUrl: a.urlAntes },
            data: { invoiceUrl: a.url, nfseId: a.nfseId, nfseNumber: a.nfseNumero, nfseIssuedAt: parseBlingDate(a.emissao), nfseFileKey: null },
          });
          r.notas += u.count;
          break;
        }
      }
    } catch (e: any) {
      const msg = e instanceof InvoiceOpError ? e.message : e?.message ?? "erro";
      r.erros.push(`${a.kind} · ${a.clientName} · ${a.description}: ${msg}`.slice(0, 400));
    }
  }
  return r;
}

// ═══════════════════════════════════════════════════════════════════════════
// 3) ORQUESTRAÇÃO
// ═══════════════════════════════════════════════════════════════════════════

// Uma rodada por empresa de cada vez (cron + botão juntos renovariam o token
// duas vezes, e o Bling invalida o refresh token antigo).
const running = new Set<string>();

export async function exclusive<T>(companyId: string, fn: () => Promise<T>): Promise<T> {
  if (running.has(companyId)) throw new Error("Já tem uma sincronização do Bling rodando. Espere terminar.");
  running.add(companyId);
  try {
    return await fn();
  } finally {
    running.delete(companyId);
  }
}

async function getCutoff(companyId: string): Promise<Date | null> {
  const integ = await prisma.blingIntegration.findUnique({ where: { companyId }, select: { financeCutoff: true } });
  return integ?.financeCutoff ?? null;
}

export interface BlingPreview {
  clientes: ClientPlan;
  financeiro: FinancePlan | null;
  financeiroAviso: string | null;
}

/** Dry-run completo: cadastro + financeiro. Nada é gravado. */
export function previewBling(companyId: string): Promise<BlingPreview> {
  return exclusive(companyId, async () => {
    const { plan: clientes } = await planClientes(companyId);
    const cutoff = await getCutoff(companyId);
    if (!cutoff) {
      return { clientes, financeiro: null, financeiroAviso: "Defina a data de corte do financeiro pra ver o que entra." };
    }
    // O financeiro casa pelo vínculo de cliente. Na pré-visualização os
    // vínculos por CNPJ ainda não foram gravados, então as contas desses
    // clientes aparecem como "sem cliente" até o 1º sync.
    let financeiro: FinancePlan;
    try {
      financeiro = await planFinanceiro(companyId, cutoff, true);
    } catch (e: any) {
      // Não perde a parte dos clientes, que já foi lida.
      return { clientes, financeiro: null, financeiroAviso: `Financeiro não lido: ${e?.message ?? "erro"}` };
    }
    return {
      clientes,
      financeiro,
      financeiroAviso:
        clientes.toLinkHere.length > 0
          ? `${clientes.toLinkHere.length} cliente(s) ainda vão ser vinculados por CNPJ no sync — as contas deles aparecem como "sem cliente" aqui até lá.`
          : null,
    };
  });
}

export interface SyncReport {
  ranAt: string;
  trigger: "manual" | "cron";
  clientes: ClientSyncResult;
  conflitos: ClientConflict[];
  financeiro: FinanceSyncResult | null;
  financeiroAviso: string | null;
  revisar: ReviewItem[];
  semCliente: FinancePlan["semCliente"];
}

/**
 * Sync de verdade: vincula cadastros e espelha o financeiro. Grava o resumo
 * (com a lista do que revisar) em BlingIntegration.lastSyncReport.
 */
export function runBlingSync(companyId: string, trigger: "manual" | "cron" = "manual"): Promise<SyncReport> {
  return exclusive(companyId, async () => {
    try {
      const { result: clientes, plan: cplan } = await syncClientes(companyId);
      const cutoff = await getCutoff(companyId);
      let financeiro: FinanceSyncResult | null = null;
      let fplan: FinancePlan | null = null;
      if (cutoff) {
        fplan = await planFinanceiro(companyId, cutoff, false);
        financeiro = await executeFinance(companyId, fplan);
        // PDF da nota e "enviada pra quem", pela cópia do e-mail do Bling. À parte:
        // caixa de e-mail fora do ar não pode derrubar o espelho.
        await syncNotasDoEmail(companyId, cutoff).catch((e) => console.error("[bling-sync] notas do e-mail:", e?.message ?? e));
      }
      const report: SyncReport = {
        ranAt: new Date().toISOString(),
        trigger,
        clientes,
        conflitos: cplan.conflicts,
        financeiro,
        financeiroAviso: cutoff ? null : "Financeiro não sincronizado: falta a data de corte.",
        revisar: fplan?.review ?? [],
        semCliente: fplan?.semCliente ?? [],
      };
      const erros = financeiro?.erros.length ?? 0;
      await prisma.blingIntegration.update({
        where: { companyId },
        data: {
          status: "ACTIVE",
          lastSyncAt: new Date(),
          lastSyncStatus: erros ? `ok com ${erros} erro(s)` : "ok",
          lastError: erros ? financeiro!.erros.slice(0, 5).join("\n") : null,
          lastClientsSynced: clientes.linked + clientes.docsFilled,
          lastInvoicesSynced: financeiro
            ? financeiro.criadas + financeiro.vinculadas + financeiro.baixadas + financeiro.canceladas + financeiro.atualizadas + financeiro.divididas + financeiro.notas
            : 0,
          lastSyncReport: JSON.parse(JSON.stringify(report)),
        },
      });
      return report;
    } catch (e: any) {
      await prisma.blingIntegration
        .update({
          where: { companyId },
          data: {
            lastSyncAt: new Date(),
            lastSyncStatus: `error: ${e?.message?.slice(0, 200) ?? "erro"}`,
            lastError: e?.message?.slice(0, 500) ?? "erro",
            status: "ERROR",
          },
        })
        .catch(() => {});
      throw e;
    }
  });
}
