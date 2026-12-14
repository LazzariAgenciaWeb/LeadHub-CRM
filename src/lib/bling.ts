/**
 * Bling API v3 — helper de OAuth + cliente HTTP.
 *
 * Só a AZZ conecta (1 conexão, guardada em BlingIntegration). Usado pra:
 *   - vincular o cadastro de clientes (contatos) por CNPJ, e
 *   - espelhar contas a receber (boletos, baixas) + NFS-e no financeiro.
 * A orquestração do sync fica em src/lib/bling-sync.ts; aqui é só OAuth + fetch.
 *
 * Fluxo OAuth (Authorization Code):
 *   1. /api/integrations/bling/connect → redireciona pro Bling (buildBlingAuthorizeUrl)
 *   2. Bling volta em /api/integrations/bling/callback?code=...&state=...
 *      → exchangeCodeForTokens → grava tokens cifrados em BlingIntegration
 *   3. getBlingAccessToken() renova automático quando o access_token expira.
 *
 * Tokens (Bling v3): access_token ~6h (21600s), refresh_token ~30 dias.
 * Cifrados via src/lib/crypto.ts (AES-256-GCM). Nunca retornados ao cliente.
 *
 * ⚠️ Os nomes de campo das respostas da API (contato/contas a receber/NF) seguem
 * a doc do Bling v3, mas devem ser confirmados no 1º sync com token real — o
 * parsing é defensivo (optional chaining + fallbacks) pra não quebrar se um
 * campo vier com nome/estrutura ligeiramente diferente.
 */

import { prisma } from "./prisma";
import { encryptSecret, decryptSecret } from "./crypto";

const CLIENT_ID = process.env.BLING_CLIENT_ID || "";
const CLIENT_SECRET = process.env.BLING_CLIENT_SECRET || "";
const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000";

export const BLING_REDIRECT_URI = `${BASE_URL.replace(/\/$/, "")}/api/integrations/bling/callback`;

// A API só responde em api.bling.com.br (o www devolve 403 desde 2026). A tela
// de autorização, aberta no navegador, continua no www.
const API_BASE = "https://api.bling.com.br/Api/v3";
const AUTH_URL = "https://www.bling.com.br/Api/v3/oauth/authorize";
const TOKEN_URL = `${API_BASE}/oauth/token`;

// Margem de segurança: renova se faltar menos de 2 min pra expirar.
const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

/** Garante que as credenciais estão configuradas — usar no início dos handlers. */
export function assertBlingConfigured() {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    throw new Error(
      "Bling não configurado. Defina BLING_CLIENT_ID e BLING_CLIENT_SECRET no .env"
    );
  }
}

export function isBlingConfigured(): boolean {
  return !!(CLIENT_ID && CLIENT_SECRET);
}

/** Monta a URL de autorização do Bling. `state` carrega CSRF + contexto. */
export function buildBlingAuthorizeUrl(state: string): string {
  assertBlingConfigured();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    state,
  });
  return `${AUTH_URL}?${params.toString()}`;
}

interface BlingTokenResponse {
  access_token: string;
  expires_in: number; // segundos (~21600)
  token_type: string; // "Bearer"
  scope?: string;
  refresh_token: string;
  error?: string;
  error_description?: string;
}

/** Header Basic base64(client_id:client_secret) — exigido pelo /oauth/token do Bling. */
function basicAuthHeader(): string {
  return "Basic " + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");
}

/** Troca o `code` do callback por tokens. */
export async function exchangeCodeForTokens(code: string): Promise<BlingTokenResponse> {
  assertBlingConfigured();
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: BLING_REDIRECT_URI,
  });
  const r = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "enable-jwt": "1", // token opaco foi descontinuado pelo Bling
    },
    body,
  });
  const json = (await r.json().catch(() => ({}))) as BlingTokenResponse;
  if (!r.ok || !json.access_token) {
    throw new Error(
      `Bling: falha ao trocar code por token (${r.status}) ${json.error_description || json.error || ""}`
    );
  }
  return json;
}

/** Renova o access_token usando o refresh_token. */
export async function refreshBlingToken(refreshToken: string): Promise<BlingTokenResponse> {
  assertBlingConfigured();
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  const r = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "enable-jwt": "1", // token opaco foi descontinuado pelo Bling
    },
    body,
  });
  const json = (await r.json().catch(() => ({}))) as BlingTokenResponse;
  if (!r.ok || !json.access_token) {
    throw new Error(
      `Bling: falha ao renovar token (${r.status}) ${json.error_description || json.error || ""}`
    );
  }
  return json;
}

/** Persiste tokens (cifrados) na BlingIntegration da empresa. */
async function persistTokens(
  companyId: string,
  tokens: BlingTokenResponse,
  createdById?: string | null
) {
  const expiresAt = new Date(Date.now() + tokens.expires_in * 1000);
  const data = {
    accessTokenEnc: encryptSecret(tokens.access_token),
    refreshTokenEnc: encryptSecret(tokens.refresh_token),
    tokenExpiresAt: expiresAt,
    status: "ACTIVE" as const,
    lastError: null,
  };
  await prisma.blingIntegration.upsert({
    where: { companyId },
    update: data,
    create: { companyId, createdById: createdById ?? null, ...data },
  });
}

/** Salva a conexão inicial (chamado no callback). */
export async function saveBlingConnection(
  companyId: string,
  tokens: BlingTokenResponse,
  createdById?: string | null
) {
  await persistTokens(companyId, tokens, createdById);
}

/**
 * Retorna um access_token válido pra empresa, renovando automaticamente se
 * estiver perto de expirar. Lança se não houver conexão ou o refresh falhar
 * (nesse caso marca a integração como EXPIRED pra UI pedir reconexão).
 */
export async function getBlingAccessToken(companyId: string): Promise<string> {
  assertBlingConfigured();
  const integ = await prisma.blingIntegration.findUnique({ where: { companyId } });
  if (!integ || !integ.accessTokenEnc || !integ.refreshTokenEnc) {
    throw new Error("Bling não conectado para esta empresa.");
  }

  const expired =
    !integ.tokenExpiresAt || integ.tokenExpiresAt.getTime() - Date.now() < EXPIRY_MARGIN_MS;

  if (!expired) {
    return decryptSecret(integ.accessTokenEnc);
  }

  // Renova — uma renovação por vez: o Bling troca o refresh_token a cada uso,
  // então duas renovações simultâneas derrubariam a conexão.
  const inFlight = refreshing.get(companyId);
  if (inFlight) return inFlight;
  const p = (async () => {
    try {
      const refreshToken = decryptSecret(integ.refreshTokenEnc!);
      const tokens = await refreshBlingToken(refreshToken);
      await persistTokens(companyId, tokens);
      return tokens.access_token;
    } catch (e: any) {
      await prisma.blingIntegration.update({
        where: { companyId },
        data: { status: "EXPIRED", lastError: e?.message?.slice(0, 500) ?? "refresh falhou" },
      });
      throw new Error("Bling: sessão expirada. Reconecte a conta em Configurações → Bling.");
    } finally {
      refreshing.delete(companyId);
    }
  })();
  refreshing.set(companyId, p);
  return p;
}

const refreshing = new Map<string, Promise<string>>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch autenticado na API v3 do Bling. Trata 429 (rate limit ~3 req/s) com
 * um retry curto. Retorna o JSON já parseado.
 */
export async function blingFetch<T = any>(
  companyId: string,
  path: string,
  init?: RequestInit,
  _retry = 0
): Promise<T> {
  const token = await getBlingAccessToken(companyId);
  const r = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      // Só com token JWT: conexão antiga (opaca) segue valendo até renovar.
      ...(token.split(".").length === 3 ? { "enable-jwt": "1" } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (r.status === 429 && _retry < 3) {
    await sleep(1000 * (_retry + 1));
    return blingFetch<T>(companyId, path, init, _retry + 1);
  }

  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error(`Bling API ${r.status} em ${path}: ${txt.slice(0, 300)}`);
  }
  return (await r.json().catch(() => ({}))) as T;
}

// ── Tipos parciais das respostas (só o que usamos) ──────────────────────────
//
// ⚠️ Nomes conforme a doc pública do Bling v3, ainda NÃO conferidos com token
// real (a API interna da tela do Bling usa outro formato — ex.: `cnpj` em vez
// de `numeroDocumento` — então não serve de prova). Por isso o parsing é
// defensivo e a pré-visualização devolve uma amostra crua (`amostra`) pra
// conferir no 1º uso antes de ligar o sync.

export interface BlingContato {
  id: number;
  nome?: string;
  fantasia?: string;
  numeroDocumento?: string; // CPF/CNPJ
  tipo?: string; // "F" | "J" | "E"
  email?: string;
  telefone?: string;
  celular?: string;
  situacao?: string;
  tiposContato?: Array<{ id?: number; descricao?: string }>;
}

/**
 * Situação da conta a receber no Bling v3:
 *   1 = Em aberto · 2 = Recebido · 3 = Parcialmente recebido · 4 = Devolvido · 5 = Cancelado
 *   6 = Devolvido parcial · 7 = Confirmado (sem regra no espelho → vão pra revisão)
 */
export const BLING_SITUACAO = { ABERTO: 1, RECEBIDO: 2, PARCIAL: 3, DEVOLVIDO: 4, CANCELADO: 5 } as const;

export interface BlingContaReceber {
  id: number;
  situacao?: number | string;
  vencimento?: string; // "YYYY-MM-DD"
  vencimentoOriginal?: string;
  valor?: number;
  saldo?: number; // quanto falta receber (detalhe)
  dataEmissao?: string;
  dataPagamento?: string; // nem sempre vem — ver borderos
  historico?: string;
  numeroDocumento?: string; // na migração = nº da FATURA da Ultra
  competencia?: string;
  linkBoleto?: string;
  linkQRCodePix?: string;
  contato?: { id?: number; nome?: string; numeroDocumento?: string };
  formaPagamento?: { id?: number; descricao?: string };
  portador?: { id?: number; descricao?: string };
  // Borderôs = os recebimentos (baixas) da conta. Pode vir como ids ou objetos.
  borderos?: Array<number | { id?: number }>;
}

export interface BlingBordero {
  id: number;
  data?: string; // data do recebimento
  historico?: string;
  portador?: { id?: number; descricao?: string };
  pagamentos?: Array<{
    contato?: { id?: number };
    numeroDocumento?: string;
    valorPago?: number;
    juros?: number;
    desconto?: number;
    acrescimo?: number;
    tarifa?: number;
  }>;
}

export interface BlingNfse {
  id: number;
  numero?: string;
  numeroRPS?: string;
  serie?: string;
  situacao?: number | string;
  dataEmissao?: string;
  valor?: number;
  link?: string;
  linkPDF?: string;
  linkNFSe?: string;
  contato?: { id?: number; nome?: string; numeroDocumento?: string };
}

/** Situação da NFS-e: 0 pendente · 1 emitida · 2 disponível · 3 cancelada. */
export function nfseValida(situacao: number | string | undefined): boolean {
  const t = String(situacao ?? "").trim();
  return !/^(0|3)$/.test(t) && !/cancel|penden/i.test(t);
}

/** Link do Bling pode vir relativo ("doc.view.php?id=…"): completa o endereço. */
export function blingUrl(link: string | null | undefined): string | null {
  const l = (link ?? "").trim();
  if (!l) return null;
  if (/^https?:\/\//i.test(l)) return l;
  return /^[a-z][a-z0-9+.-]*:/i.test(l) ? null : `https://www.bling.com.br/${l.replace(/^\/+/, "")}`;
}

/**
 * Link da NFS-e que abre pra quem NÃO tem login no Bling. O que a API devolve
 * (relatorios/danfse.php?chaveAcesso=…) cai na tela de login; com a mesma chave
 * a consulta pública nacional mostra a nota pra qualquer um.
 */
export function notaPublicaUrl(link: string | null | undefined): string | null {
  const url = blingUrl(link);
  const chave = notaSoComLogin(url) ? /[?&]chaveAcesso=(\d{50})\b/.exec(url!)?.[1] : null;
  return chave ? `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${chave}` : url;
}
export function notaSoComLogin(url: string | null | undefined): boolean {
  return /^https:\/\/www\.bling\.com\.br\/relatorios\/danfse\.php\?/.test(url ?? "");
}

/** Só dígitos de um CPF/CNPJ (chave de casamento). */
export function onlyDigits(doc: string | null | undefined): string {
  return (doc ?? "").replace(/\D/g, "");
}

const PAGE_LIMIT = 100;

/**
 * Pagina um endpoint de listagem do Bling (`pagina`/`limite`) até esgotar.
 * Retorna o array concatenado de `data`. Respeita o rate limit com um respiro
 * entre páginas. `extraQuery` aceita array (vira `chave[]=a&chave[]=b`).
 */
async function listAll<T = any>(
  companyId: string,
  path: string,
  extraQuery: Record<string, string | string[]> = {},
  maxPages = 200
): Promise<T[]> {
  const out: T[] = [];
  for (let pagina = 1; pagina <= maxPages; pagina++) {
    const qs = new URLSearchParams({ pagina: String(pagina), limite: String(PAGE_LIMIT) });
    for (const [k, v] of Object.entries(extraQuery)) {
      if (Array.isArray(v)) v.forEach((x) => qs.append(`${k}[]`, x));
      else qs.set(k, v);
    }
    const json = await blingFetch<{ data?: T[] }>(companyId, `${path}?${qs.toString()}`);
    const rows = json?.data ?? [];
    out.push(...rows);
    if (rows.length < PAGE_LIMIT) break;
    await sleep(350); // ~3 req/s
  }
  return out;
}

/** "YYYY-MM-DD" no fuso de Brasília. */
export function ymd(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** Lista todos os contatos do Bling (clientes, fornecedores, funcionários…). */
export function listContatos(companyId: string): Promise<BlingContato[]> {
  return listContatosAtivos(companyId, {});
}

/**
 * Id do tipo de contato "Cliente" no Bling (GET /contatos/tipos). Null se a
 * conta não tiver o tipo ou a resposta vier noutro formato — aí ninguém é
 * proposto pra criação (só vínculo por CNPJ).
 */
export async function getTipoClienteId(companyId: string): Promise<string | null> {
  const json = await blingFetch<{ data?: Array<{ id?: number; descricao?: string; tipoContato?: string }> }>(
    companyId,
    "/contatos/tipos"
  );
  const t = (json?.data ?? []).find((x) => /^cliente$/i.test((x.descricao ?? x.tipoContato ?? "").trim()));
  return t?.id != null ? String(t.id) : null;
}

/** Contatos de um tipo (ex.: só "Cliente"). */
export function listContatosDoTipo(companyId: string, idTipoContato: string): Promise<BlingContato[]> {
  return listContatosAtivos(companyId, { idTipoContato });
}

// Sem `criterio` o Bling lista só os "últimos incluídos"; 1 = todos. Vêm também
// os excluídos (situação E), que não podem ser vinculados a ninguém.
async function listContatosAtivos(companyId: string, filtro: Record<string, string>): Promise<BlingContato[]> {
  const todos = await listAll<BlingContato>(companyId, "/contatos", { criterio: "1", ...filtro });
  return todos.filter((c) => String(c.situacao ?? "").toUpperCase() !== "E");
}

const DAY_MS = 86_400_000;
const JANELA_DIAS = 365; // o Bling recusa (400) filtro de data com mais de 366 dias
const ANOS_A_FRENTE = 5; // parcelamento mais longo que isso não existe na carteira

/** Divide [desde, ate] em janelas que o Bling aceita, sem dia repetido. */
export function janelasDeData(desde: Date, ate: Date): Array<{ de: string; ate: string }> {
  const dia = (t: number) => new Date(t).toISOString().slice(0, 10);
  const out: Array<{ de: string; ate: string }> = [];
  const fim = Math.max(ate.getTime(), desde.getTime());
  for (let t = desde.getTime(); t <= fim; t += JANELA_DIAS * DAY_MS) {
    out.push({ de: dia(t), ate: dia(Math.min(t + (JANELA_DIAS - 1) * DAY_MS, fim)) });
  }
  return out;
}

/** Lista um período longo, uma janela por vez, sem repetir registro. */
async function listPorPeriodo<T extends { id: number }>(
  companyId: string,
  path: string,
  desde: Date,
  ate: Date,
  query: (de: string, ate: string) => Record<string, string | string[]>
): Promise<T[]> {
  const porId = new Map<string, T>();
  for (const [n, j] of janelasDeData(desde, ate).entries()) {
    if (n > 0) await sleep(350); // ~3 req/s
    for (const row of await listAll<T>(companyId, path, query(j.de, j.ate))) porId.set(String(row.id), row);
  }
  return [...porId.values()];
}

/** Contas a receber com VENCIMENTO a partir de `desde` (data de corte). */
export function listContasReceber(companyId: string, desde: Date): Promise<BlingContaReceber[]> {
  const ate = new Date(Math.max(Date.now(), desde.getTime()) + ANOS_A_FRENTE * 365 * DAY_MS);
  return listPorPeriodo<BlingContaReceber>(companyId, "/contas/receber", desde, ate, (de, fim) => ({
    tipoFiltroData: "V",
    dataInicial: de,
    dataFinal: fim,
  }));
}

/** Detalhe de uma conta a receber (histórico, nº documento, boleto, borderôs). */
export async function getContaReceber(companyId: string, id: number | string): Promise<BlingContaReceber | null> {
  const json = await blingFetch<{ data?: BlingContaReceber }>(companyId, `/contas/receber/${id}`);
  return json?.data ?? null;
}

const ANOS_ATRAS = 3; // conta em aberto mais velha que isso não existe na carteira

const janelaAbertos = () => {
  const agora = Date.now();
  return [new Date(agora - ANOS_ATRAS * 365 * DAY_MS), new Date(agora + ANOS_A_FRENTE * 365 * DAY_MS)] as const;
};

/** Em aberto ou parcialmente pago — o que a tela do Bling mostra em "Em aberto". */
export function contaEmAberto(c: { situacao?: number | string }): boolean {
  const s = Number(c.situacao);
  return s === BLING_SITUACAO.ABERTO || s === BLING_SITUACAO.PARCIAL;
}

/** Todas as contas a receber em aberto, de qualquer vencimento (Painel financeiro). */
export async function listContasReceberAbertas(companyId: string): Promise<BlingContaReceber[]> {
  const [desde, ate] = janelaAbertos();
  const rows = await listPorPeriodo<BlingContaReceber>(companyId, "/contas/receber", desde, ate, (de, fim) => ({
    tipoFiltroData: "V",
    dataInicial: de,
    dataFinal: fim,
    situacoes: [String(BLING_SITUACAO.ABERTO), String(BLING_SITUACAO.PARCIAL)],
  }));
  return rows.filter(contaEmAberto);
}

/** Conta a pagar. A listagem só traz id/situação/vencimento/valor/contato.id. */
export interface BlingContaPagar {
  id: number;
  situacao?: number | string;
  vencimento?: string;
  valor?: number;
  saldo?: number; // quanto falta pagar (detalhe)
  historico?: string; // detalhe
  contato?: { id?: number; nome?: string };
}

/** Todas as contas a pagar em aberto. Aqui o filtro de situação aceita uma por vez. */
export async function listContasPagarAbertas(companyId: string): Promise<BlingContaPagar[]> {
  const [desde, ate] = janelaAbertos();
  const porId = new Map<string, BlingContaPagar>();
  for (const situacao of [BLING_SITUACAO.ABERTO, BLING_SITUACAO.PARCIAL]) {
    const rows = await listPorPeriodo<BlingContaPagar>(companyId, "/contas/pagar", desde, ate, (de, fim) => ({
      dataVencimentoInicial: de,
      dataVencimentoFinal: fim,
      situacao: String(situacao),
    }));
    for (const r of rows) if (contaEmAberto(r)) porId.set(String(r.id), r);
    await sleep(350);
  }
  return [...porId.values()];
}

/** Detalhe de uma conta a pagar (histórico e saldo). */
export async function getContaPagar(companyId: string, id: number | string): Promise<BlingContaPagar | null> {
  const json = await blingFetch<{ data?: BlingContaPagar }>(companyId, `/contas/pagar/${id}`);
  return json?.data ?? null;
}

/** Cadastro de um contato (fornecedor, funcionário, cliente…). */
export async function getContato(companyId: string, id: number | string): Promise<BlingContato | null> {
  const json = await blingFetch<{ data?: BlingContato }>(companyId, `/contatos/${id}`);
  return json?.data ?? null;
}

/** Borderô = um recebimento (data + valores pagos). */
export async function getBordero(companyId: string, id: number | string): Promise<BlingBordero | null> {
  const json = await blingFetch<{ data?: BlingBordero }>(companyId, `/borderos/${id}`);
  return json?.data ?? null;
}

/** NFS-e (nota de SERVIÇO — é o que a AZZ emite) a partir de `desde`. */
export function listNfse(companyId: string, desde: Date): Promise<BlingNfse[]> {
  // Nota não tem emissão futura: vai até amanhã (folga de fuso).
  return listPorPeriodo<BlingNfse>(companyId, "/nfse", desde, new Date(Date.now() + DAY_MS), (de, fim) => ({
    dataEmissaoInicial: de,
    dataEmissaoFinal: fim,
  }));
}

/** Detalhe da NFS-e (links do PDF/da nota). */
export async function getNfse(companyId: string, id: number | string): Promise<BlingNfse | null> {
  const json = await blingFetch<{ data?: BlingNfse }>(companyId, `/nfse/${id}`);
  return json?.data ?? null;
}

/**
 * Cria um contato no Bling a partir de uma empresa do GoHub. Só é chamado
 * por pedido explícito (itens marcados na pré-visualização), nunca pelo cron.
 */
export async function createContato(
  companyId: string,
  input: { nome: string; documento?: string; email?: string; telefone?: string }
): Promise<number> {
  const doc = onlyDigits(input.documento);
  const body: Record<string, any> = { nome: input.nome, situacao: "A" };
  if (doc) {
    body.numeroDocumento = doc;
    body.tipo = doc.length > 11 ? "J" : "F"; // CNPJ=14, CPF=11
  }
  if (input.email) body.email = input.email;
  if (input.telefone) body.telefone = input.telefone;

  const json = await blingFetch<{ data?: { id?: number } }>(companyId, "/contatos", {
    method: "POST",
    body: JSON.stringify(body),
  });
  const id = json?.data?.id;
  if (!id) throw new Error("Bling: contato criado mas sem id na resposta.");
  return id;
}
