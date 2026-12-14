/**
 * Painel financeiro: copia as contas em aberto do Bling (a receber e a pagar)
 * pra tabela BlingTitulo. É SÓ LEITURA: não cria, baixa nem altera cobrança do
 * GoHub (isso é o bling-sync) e nunca escreve no Bling.
 *
 * As duas listas são independentes: sem a permissão de contas a pagar no
 * aplicativo do Bling, a de contas a receber continua funcionando. Quando uma
 * leitura falha, a cópia anterior fica como está e o erro aparece na tela.
 */

import { prisma } from "./prisma";
import { exclusive } from "./bling-sync";
import {
  BLING_SITUACAO,
  getContaPagar,
  getContaReceber,
  getContato,
  listContasPagarAbertas,
  listContasReceberAbertas,
} from "./bling";

export type PainelKind = "RECEBER" | "PAGAR";
export interface PainelLeitura {
  /** Última leitura que deu certo. */
  at: string | null;
  error: string | null;
}
export type PainelStatus = Record<PainelKind, PainelLeitura>;

const DETALHE_VALE_MS = 24 * 3600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Respiro entre chamadas de detalhe (rate limit do Bling ~3 req/s). */
async function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const r = await fn();
  await sleep(340);
  return r;
}

const cents = (v: unknown): number | null => {
  const n = Number(v);
  return v == null || v === "" || !Number.isFinite(n) ? null : Math.round(n * 100);
};

function dataBling(d: string | undefined): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(d ?? "");
  if (!m || m[1].startsWith("0000")) return null;
  const dt = new Date(`${m[1]}T12:00:00Z`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function lerStatus(json: unknown): PainelStatus {
  const s = (json ?? {}) as Partial<PainelStatus>;
  const um = (k: PainelKind): PainelLeitura => ({ at: s[k]?.at ?? null, error: s[k]?.error ?? null });
  return { RECEBER: um("RECEBER"), PAGAR: um("PAGAR") };
}

function mensagem(kind: PainelKind, e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/Bling API 40[13]/.test(msg) || /insufficient_scope/i.test(msg)) {
    const lista = kind === "PAGAR" ? "Contas a pagar" : "Contas a receber";
    return `O Bling não liberou a leitura. Marque a permissão "${lista}" no aplicativo, dentro do Bling, e reconecte em Configurações → Bling.`;
  }
  return `Não consegui ler do Bling: ${msg.slice(0, 200)}`;
}

async function lerLista(companyId: string, kind: PainelKind) {
  const rows = kind === "PAGAR" ? await listContasPagarAbertas(companyId) : await listContasReceberAbertas(companyId);
  const antes = new Map(
    (await prisma.blingTitulo.findMany({ where: { companyId, kind } })).map((t) => [t.blingId, t] as const),
  );
  const nomes = new Map<string, string>();

  const out = [];
  for (const r of rows) {
    const amountCents = cents(r.valor);
    const dueDate = dataBling(r.vencimento);
    // Conta sem valor ou vencimento legível deixaria o total errado em silêncio.
    if (amountCents == null || !dueDate) throw new Error(`conta ${r.id} veio sem valor ou vencimento`);

    const blingId = String(r.id);
    const situacao = Number(r.situacao);
    const contactId = r.contato?.id ? String(r.contato.id) : null;
    const velho = antes.get(blingId);
    const parcial = situacao === BLING_SITUACAO.PARCIAL;
    // O detalhe custa uma chamada por conta: só quando é nova, mudou, passou de
    // um dia ou é parcial (o saldo muda sem mudar nada na listagem).
    const detalheVale =
      !!velho?.detailAt &&
      velho.amountCents === amountCents &&
      velho.situacao === situacao &&
      velho.contactId === contactId &&
      velho.dueDate.getTime() === dueDate.getTime() &&
      Date.now() - velho.detailAt.getTime() < DETALHE_VALE_MS;

    let openCents = amountCents;
    let description = velho?.description ?? null;
    let detailAt = velho?.detailAt ?? null;
    if (parcial || (kind === "PAGAR" && !detalheVale)) {
      const d = await throttled(() => (kind === "PAGAR" ? getContaPagar(companyId, r.id) : getContaReceber(companyId, r.id)));
      if (parcial) {
        const saldo = cents(d?.saldo);
        if (saldo == null) throw new Error(`conta ${r.id} está paga em parte e veio sem o saldo`);
        openCents = saldo;
      }
      if (kind === "PAGAR") description = d?.historico?.trim() || null;
      detailAt = new Date();
    }

    // Contas a receber já vem com o nome; contas a pagar só com o id.
    let contactName = r.contato?.nome?.trim() || null;
    if (!contactName && contactId) {
      contactName = nomes.get(contactId) ?? (detalheVale ? velho!.contactName : null);
      if (!contactName) {
        const c = await throttled(() => getContato(companyId, contactId));
        contactName = c?.nome?.trim() || c?.fantasia?.trim() || null;
      }
      if (contactName) nomes.set(contactId, contactName);
    }

    out.push({ companyId, kind, blingId, situacao, amountCents, openCents, dueDate, contactId, contactName, description, detailAt });
  }

  await prisma.$transaction([
    prisma.blingTitulo.deleteMany({ where: { companyId, kind } }),
    prisma.blingTitulo.createMany({ data: out }),
  ]);
}

/** Atualiza a cópia do painel. Nunca lança por causa de uma lista: o erro vai no status. */
export function syncBlingPanel(companyId: string): Promise<PainelStatus> {
  return exclusive(companyId, async () => {
    const integ = await prisma.blingIntegration.findUnique({ where: { companyId }, select: { panelStatus: true } });
    const status = lerStatus(integ?.panelStatus);
    for (const kind of ["RECEBER", "PAGAR"] as const) {
      try {
        await lerLista(companyId, kind);
        status[kind] = { at: new Date().toISOString(), error: null };
      } catch (e) {
        status[kind] = { at: status[kind].at, error: mensagem(kind, e) };
      }
    }
    await prisma.blingIntegration.update({ where: { companyId }, data: { panelStatus: { ...status } as object } });
    return status;
  });
}
