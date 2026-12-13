"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Receipt, Repeat, FileText, AlertTriangle, TrendingUp,
  ChevronLeft, ChevronRight, Check, ArrowRight, Info, Wallet,
} from "lucide-react";
import FinanceiroTabs from "../FinanceiroTabs";
import { billingGroupKey } from "@/lib/invoice-split";
import { brlFromCents, CYCLE_LABEL, monthLabel, type Cycle } from "../lib";

export interface LancamentosData {
  month: string;
  prevMonth: string;
  nextMonth: string;
  contratosAtivos: number;
  competencia: { previstoCents: number; faturadoCents: number; faltaFaturarCents: number };
  pendentes: {
    id: string; label: string; cliente: string; clienteId: string;
    amountCents: number; cycle: string;
    /** Dia do vencimento combinado no contrato. Null = usa o dia do lote. */
    billingDay: number | null;
    /** Boleto que este serviço divide com outros do mesmo cliente. */
    grupo: string | null;
    /** Cobrado pelo Bling: aparece pra acompanhar, mas não se fatura aqui. */
    doBling: boolean;
    /** Particularidades da cobrança deste cliente (NF no mês, Pix, avisar…). */
    obs: string | null;
    /** Telefone (só dígitos) do contato financeiro — atalho pro WhatsApp. */
    whatsapp: string | null;
    contato: string | null;
    /** Site/domínio do cliente — entra na busca. */
    site: string | null;
  }[];
  /** Contratos ignorados NESTA competência, com motivo — decisão de não faturar. */
  ignorados: {
    skipId: string; serviceId: string; label: string; cliente: string;
    amountCents: number; reason: string | null; por: string | null;
  }[];
  /** Vendas fechadas na competência — inclui pontual, que não tem contrato. */
  vendasDoMes: {
    id: string; title: string; cliente: string | null;
    amountCents: number; kind: string;
    faturado: boolean; pago: boolean; marcadoSemCobranca: boolean;
  }[];
  pontualAFaturarCents: number;
  /** Cobranças em aberto que vencem nesta competência (+ vencidas de antes). */
  aReceber: {
    id: string; clienteId: string; cliente: string; descricao: string;
    amountCents: number; dueDate: string; parcela: string | null;
    origem: "venda" | "contrato" | "avulsa"; whatsapp: string | null; vencida: boolean;
  }[];
  /** Vendas fechadas antes desta competência e ainda sem cobrança. */
  vendasAtrasadas: {
    id: string; title: string; cliente: string | null;
    amountCents: number; kind: string; closedAt: string; marcadoSemCobranca: boolean;
    clienteId: string | null;
    /** Venda recorrente de cliente sem contrato recorrente ativo cadastrado. */
    faltaContrato: boolean;
  }[];
}

const card = "bg-[#0f1623] border border-[#1e2d45] rounded-xl p-5";
const input =
  "bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500";

export default function LancamentosPanel({ data }: { data: LancamentosData }) {
  const router = useRouter();
  const c = data.competencia;
  const vendasFaturadasCents = data.vendasDoMes
    .filter((s) => s.faturado)
    .reduce((n, s) => n + s.amountCents, 0);
  const vendasAtrasadasCents = data.vendasAtrasadas.reduce((n, s) => n + s.amountCents, 0);
  const aReceberCents = data.aReceber.reduce((n, i) => n + i.amountCents, 0);
  const vencidasCents = data.aReceber.filter((i) => i.vencida).reduce((n, i) => n + i.amountCents, 0);

  // Lançamento das cobranças recorrentes da competência. Antes só dava pra
  // criar uma a uma abrindo cada empresa — inviável com dezenas de contratos.
  const [faturando, setFaturando] = useState(false);
  const [dueDay, setDueDay] = useState("10");
  const [faturarErr, setFaturarErr] = useState("");
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [busca, setBusca] = useState("");
  const [ignorando, setIgnorando] = useState<string | null>(null);
  const [motivoIgnorar, setMotivoIgnorar] = useState("");
  const [mostrarIgnorados, setMostrarIgnorados] = useState(false);

  async function ignorar(serviceId: string) {
    setFaturando(true);
    setFaturarErr("");
    try {
      const res = await fetch("/api/financeiro/ignorar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: data.month, serviceId, reason: motivoIgnorar }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        setFaturarErr(e.error ?? "Não foi possível ignorar.");
        return;
      }
      setIgnorando(null);
      setMotivoIgnorar("");
      setSelecionados((prev) => {
        const next = new Set(prev);
        next.delete(serviceId);
        return next;
      });
      router.refresh();
    } finally {
      setFaturando(false);
    }
  }

  /** Baixa da cobrança direto na conferência — sem abrir o cliente. */
  async function darBaixa(clienteId: string, invoiceId: string) {
    setFaturando(true);
    setFaturarErr("");
    try {
      const res = await fetch(`/api/empresas/${clienteId}/financeiro/${invoiceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "PAGO" }),
      });
      if (!res.ok) {
        setFaturarErr("Não foi possível dar baixa na cobrança.");
        return;
      }
      router.refresh();
    } finally {
      setFaturando(false);
    }
  }

  async function reverterIgnorado(skipId: string) {
    setFaturando(true);
    try {
      await fetch(`/api/financeiro/ignorar?id=${skipId}`, { method: "DELETE" });
      router.refresh();
    } finally {
      setFaturando(false);
    }
  }

  // A seleção sobrevive à navegação: a conferência é interrompida toda hora
  // (abrir a fatura de um cliente, conferir no Bling, voltar). Guardada por
  // competência no navegador; some ao faturar ou ao desmarcar tudo.
  const storageKey = `leadhub:faturar-selecionados:${data.month}`;
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const ids = raw ? (JSON.parse(raw) as string[]) : [];
      const validos = new Set(data.pendentes.filter((p) => !p.doBling).map((p) => p.id));
      setSelecionados(new Set(ids.filter((id) => validos.has(id))));
    } catch {
      setSelecionados(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);
  useEffect(() => {
    try {
      if (selecionados.size === 0) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify([...selecionados]));
    } catch {
      // navegador sem storage (aba privada restrita) — segue só em memória
    }
  }, [selecionados, storageKey]);
  // Boleto com vários serviços é lançado inteiro: marcar um marca os outros.
  const toggle = (id: string) => {
    const alvo = data.pendentes.find((p) => p.id === id);
    const grupo = billingGroupKey(alvo?.grupo);
    const ids = grupo
      ? data.pendentes.filter((p) => p.clienteId === alvo!.clienteId && billingGroupKey(p.grupo) === grupo).map((p) => p.id)
      : [id];
    setSelecionados((prev) => {
      const next = new Set(prev);
      const marcar = !prev.has(id);
      ids.forEach((x) => (marcar ? next.add(x) : next.delete(x)));
      return next;
    });
  };
  const marcados = data.pendentes.filter((p) => selecionados.has(p.id));
  const totalMarcadoCents = marcados.reduce((n, p) => n + p.amountCents, 0);
  // "Selecionar todos" opera sobre o VISÍVEL — buscar "clínica" e selecionar
  // marca só as clínicas, que é a intenção.
  const pendentesVisiveis = data.pendentes.filter(
    (p) =>
      !busca.trim() ||
      // Domínio entra na busca: quem não lembra razão social nem fantasia
      // costuma lembrar o site.
      `${p.cliente} ${p.label} ${p.site ?? ""}`
        .toLowerCase()
        .includes(busca.trim().toLowerCase()),
  );
  const faturaveis = data.pendentes.filter((p) => !p.doBling);
  const doBlingQtd = data.pendentes.length - faturaveis.length;
  const selecionaveis = pendentesVisiveis.filter((p) => !p.doBling);
  const todosMarcados =
    selecionaveis.length > 0 && selecionaveis.every((p) => selecionados.has(p.id));

  /**
   * `competencia` permite lançar numa competência ANTERIOR — é assim que se
   * quita o atraso: a cobrança nasce no mês a que ela pertence, não no mês em
   * que a pessoa lembrou de faturar.
   */
  async function faturar(serviceIds?: string[], competencia?: string) {
    setFaturando(true);
    setFaturarErr("");
    try {
      const res = await fetch("/api/financeiro/faturar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          month: competencia ?? data.month,
          dueDay: Number(dueDay) || 10,
          serviceIds,
        }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        setFaturarErr(e.error ?? "Não foi possível lançar as cobranças.");
        return;
      }
      setSelecionados(new Set());
      router.refresh();
    } finally {
      setFaturando(false);
    }
  }

  return (
    <div className="p-6 space-y-6 overflow-y-auto">
      {/* Cabeçalho + navegação de competência */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-white font-bold text-xl flex items-center gap-2">
            <Receipt className="w-5 h-5 text-amber-400" />
            Lançamentos do mês
          </h1>
          <p className="text-slate-500 text-sm mt-0.5">
            Fechamento da competência: faturar os contratos recorrentes e conferir as vendas.
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Link href={`/financeiro/lancamentos?mes=${data.prevMonth}`} className="p-2 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-white hover:border-indigo-500 transition-colors">
            <ChevronLeft className="w-4 h-4" />
          </Link>
          <span className="px-3 py-1.5 text-sm text-white font-medium min-w-[150px] text-center">
            {monthLabel(data.month)}
          </span>
          <Link href={`/financeiro/lancamentos?mes=${data.nextMonth}`} className="p-2 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-white hover:border-indigo-500 transition-colors">
            <ChevronRight className="w-4 h-4" />
          </Link>
        </div>
      </div>

      <FinanceiroTabs />

      {/* Resumo da competência — contexto do fechamento, sem sair da tela */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className={card}>
          <div className="flex items-center gap-2 text-slate-500 text-xs font-medium uppercase tracking-wide">
            <Repeat className="w-3.5 h-3.5" /> Previsto no mês
          </div>
          <div className="mt-2 text-2xl font-bold text-indigo-400">{brlFromCents(c.previstoCents)}</div>
        </div>
        <div className={card}>
          <div className="flex items-center gap-2 text-slate-500 text-xs font-medium uppercase tracking-wide">
            <FileText className="w-3.5 h-3.5" /> Já faturado
          </div>
          <div className="mt-2 text-2xl font-bold text-white">{brlFromCents(c.faturadoCents)}</div>
        </div>
        <div className={card}>
          <div className="flex items-center gap-2 text-slate-500 text-xs font-medium uppercase tracking-wide">
            <AlertTriangle className="w-3.5 h-3.5" /> Falta faturar
          </div>
          <div className={`mt-2 text-2xl font-bold ${c.faltaFaturarCents > 0 ? "text-amber-400" : "text-emerald-400"}`}>
            {brlFromCents(c.faltaFaturarCents)}
          </div>
        </div>
      </div>

      {/* Atrasados — o que ficou pra trás continua visível em QUALQUER mês que
          você abrir, até virar cobrança. Sem isto, contrato esquecido some da
          tela na virada do mês e nunca mais é cobrado. */}
      {data.vendasAtrasadas.length > 0 && (
        <div className="bg-[#0f1623] border border-red-500/30 rounded-xl p-5">
          <div className="flex items-center justify-between mb-1 flex-wrap gap-2">
            <h2 className="text-white font-semibold text-sm flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-400" />
              Vendas de meses anteriores sem cobrança
            </h2>
            <span className="text-xs text-red-300">
              {data.vendasAtrasadas.length} venda(s) · <b>{brlFromCents(vendasAtrasadasCents)}</b>
            </span>
          </div>
          <p className="text-xs text-slate-500 mb-3">
            Não depende do mês que você está vendo: ficam aqui até virar cobrança ou receber
            &ldquo;Não se aplica&rdquo; no faturamento, na esteira.
          </p>

          <div className="space-y-1.5 max-h-[360px] overflow-y-auto">
            {/* Viram fatura pela esteira, que é onde se define o vencimento e
                se confere o cliente. */}
            {data.vendasAtrasadas.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-red-500/[0.04] border border-transparent hover:border-red-500/20 transition-colors group"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-white truncate">
                    {s.title}
                    <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-slate-500/15 text-slate-400">
                      venda {s.kind === "RECORRENTE" ? "recorrente" : "pontual"}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 truncate">
                    {s.cliente ?? <span className="text-amber-500">sem cliente vinculado</span>}
                    {" · fechada em "}
                    {new Date(s.closedAt).toLocaleDateString("pt-BR")}
                    {s.marcadoSemCobranca && (
                      <span className="text-amber-400" title="Marcada como faturada na esteira, mas sem cobrança gerada">
                        {" · ⚠ marcada sem cobrança"}
                      </span>
                    )}
                    {s.faltaContrato && s.clienteId && (
                      <>
                        {" · "}
                        <Link
                          href={`/empresas/${s.clienteId}#financeiro`}
                          className="text-amber-400 hover:underline"
                          title="Venda recorrente é cobrada pelo contrato do cliente, todo mês. Este cliente não tem contrato recorrente ativo — cadastre em Serviços contratados."
                        >
                          ⚠ falta cadastrar o contrato recorrente no cliente
                        </Link>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-sm text-red-300 font-medium">{brlFromCents(s.amountCents)}</span>
                  <Link
                    href="/financeiro/esteira"
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-white/5 text-slate-400 hover:bg-indigo-500/15 hover:text-indigo-300 transition-colors"
                  >
                    Abrir na esteira
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* A receber no mês — inclui a parcela 2/12 de uma venda já faturada,
          que sai da fila de faturamento e sem esta lista não apareceria mais
          em lugar nenhum até vencer. */}
      {data.aReceber.length > 0 && (
        <div className={card}>
          <div className="flex items-center justify-between mb-1 flex-wrap gap-2">
            <h2 className="text-white font-semibold text-sm flex items-center gap-2">
              <Wallet className="w-4 h-4 text-emerald-400" />
              A receber neste mês
            </h2>
            <span className="text-xs text-slate-500">
              {data.aReceber.length} cobrança(s) · <b className="text-white">{brlFromCents(aReceberCents)}</b>
              {vencidasCents > 0 && (
                <> · <span className="text-red-400">{brlFromCents(vencidasCents)} vencido</span></>
              )}
            </span>
          </div>
          <p className="text-xs text-slate-600 mb-3">
            Cobranças em aberto que vencem na competência, mais as vencidas de meses anteriores.
            Parcela de venda aparece aqui no mês dela — é o lembrete de cobrar.
          </p>

          <div className="space-y-1.5 max-h-[380px] overflow-y-auto">
            {data.aReceber.map((i) => (
              <div
                key={i.id}
                className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border transition-colors ${
                  i.vencida
                    ? "bg-red-500/[0.05] border-red-500/20"
                    : "bg-white/[0.02] border-transparent hover:border-[#1e2d45]"
                }`}
              >
                <Link href={`/empresas/${i.clienteId}#financeiro`} className="min-w-0 flex-1">
                  <div className="text-sm text-white truncate">
                    {i.cliente}
                    {i.parcela && (
                      <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300">
                        parcela {i.parcela}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500 truncate">
                    {i.descricao}
                    <span className={i.vencida ? "text-red-400" : "text-slate-600"}>
                      {i.vencida ? " · venceu " : " · vence "}
                      {new Date(i.dueDate).toLocaleDateString("pt-BR")}
                    </span>
                  </div>
                </Link>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className={`text-sm font-medium ${i.vencida ? "text-red-300" : "text-slate-300"}`}>
                    {brlFromCents(i.amountCents)}
                  </span>
                  {i.whatsapp && (
                    <Link
                      href={`/whatsapp?abrir=${i.whatsapp}`}
                      title="Cobrar pelo inbox"
                      className="px-2 py-1 rounded-md text-[11px] font-medium text-green-400 bg-green-500/10 hover:bg-green-500/20 transition-colors"
                    >
                      💬
                    </Link>
                  )}
                  <button
                    onClick={() => darBaixa(i.clienteId, i.id)}
                    disabled={faturando}
                    title="Marcar como paga"
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-white/5 text-slate-400 hover:bg-emerald-500/15 hover:text-emerald-300 disabled:opacity-40 transition-colors"
                  >
                    Recebi
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Fila de faturamento */}
      <div className={card}>
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-white font-semibold text-sm flex items-center gap-2">
            <FileText className="w-4 h-4 text-amber-400" />
            A faturar neste mês
          </h2>
          <span className="text-xs text-slate-500">
            {data.contratosAtivos} contrato(s) ativo(s)
          </span>
        </div>
        <p className="text-xs text-slate-600 mb-3">
          Contratos recorrentes sem cobrança lançada na competência. Lista derivada —
          some sozinha quando a cobrança é criada.
        </p>

        {/* Fechamento do mês: lança tudo de uma vez e depois confere o que
            sobrou na própria lista. Idempotente — repetir não duplica. */}
        {doBlingQtd > 0 && (
          <p className="text-xs text-indigo-300/90 mb-3">
            {doBlingQtd} serviço(s) são cobrados pelo Bling: a cobrança aparece aqui sozinha depois de gerada lá.
          </p>
        )}
        {faturaveis.length > 0 && (
          <div className="mb-3 flex flex-wrap items-end gap-2 pb-3 border-b border-[#1e2d45]">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-slate-500">Vencimento (dia)</span>
              <input
                type="number"
                min={1}
                max={31}
                value={dueDay}
                onChange={(e) => setDueDay(e.target.value)}
                className={`${input} w-20`}
              />
            </label>
            <button
              onClick={() => faturar(marcados.length > 0 ? marcados.map((p) => p.id) : undefined)}
              disabled={faturando}
              className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-sm font-medium flex items-center gap-1.5"
            >
              <Check className="w-3.5 h-3.5" />
              {faturando
                ? "Lançando…"
                : marcados.length > 0
                  ? `Faturar selecionados (${marcados.length}) · ${brlFromCents(totalMarcadoCents)}`
                  : `Faturar todos (${faturaveis.length})`}
            </button>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={todosMarcados}
                onChange={() =>
                  setSelecionados((prev) => {
                    const next = new Set(prev);
                    if (todosMarcados) selecionaveis.forEach((p) => next.delete(p.id));
                    else selecionaveis.forEach((p) => next.add(p.id));
                    return next;
                  })
                }
                className="accent-amber-500 w-3.5 h-3.5"
              />
              {todosMarcados ? "Limpar seleção" : busca.trim() ? "Selecionar visíveis" : "Selecionar todos"}
            </label>
            <span className="text-[11px] text-slate-600 basis-full">
              Cria as cobranças de {monthLabel(data.month)}. Contrato com dia de vencimento
              combinado usa o dia dele; o resto vence no dia {dueDay || "10"}.
              Contrato que já tem cobrança na competência é ignorado.
            </span>
            {faturarErr && (
              <span className="text-[11px] text-red-400 basis-full">{faturarErr}</span>
            )}
          </div>
        )}

        {data.pendentes.length > 0 && (
          <input
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar cliente ou serviço…"
            className={`${input} w-full mb-2`}
          />
        )}

        {data.pendentes.length === 0 ? (
          <div className="py-8 text-center text-slate-600 text-sm">
            {data.contratosAtivos === 0
              ? "Nenhum contrato recorrente cadastrado ainda."
              : "Tudo faturado nesta competência."}
          </div>
        ) : pendentesVisiveis.length === 0 ? (
          <div className="py-8 text-center text-slate-600 text-sm">
            Nenhum contrato bate com a busca.
          </div>
        ) : (
          <div className="space-y-1.5 max-h-[420px] overflow-y-auto">
            {pendentesVisiveis.map((p) => (
              <div
                key={p.id}
                className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border transition-colors group ${
                  selecionados.has(p.id)
                    ? "bg-amber-500/[0.07] border-amber-500/30"
                    : "bg-white/[0.02] border-transparent hover:border-[#1e2d45]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={selecionados.has(p.id)}
                  onChange={() => toggle(p.id)}
                  disabled={p.doBling}
                  className="accent-amber-500 w-3.5 h-3.5 flex-shrink-0"
                  aria-label={`Selecionar ${p.cliente} — ${p.label}`}
                />
                <Link href={`/empresas/${p.clienteId}#financeiro`} className="min-w-0 flex-1">
                  <div className="text-sm text-white truncate">{p.cliente}</div>
                  <div className="text-xs text-slate-500 truncate">
                    {p.label}
                    <span className="text-slate-600"> · {CYCLE_LABEL[(p.cycle as Cycle)] ?? p.cycle}</span>
                    {/* Vencimento que a cobrança vai receber — o do contrato
                        quando existe, senão o dia escolhido pro lote. */}
                    <span className={p.billingDay ? "text-slate-500" : "text-slate-600"}>
                      {" · vence dia "}{p.billingDay ?? (dueDay || "10")}
                      {!p.billingDay && " (padrão)"}
                    </span>
                    {p.grupo && <span className="text-indigo-300/80"> · boleto: {p.grupo}</span>}
                    {p.site && (
                      <span className="text-indigo-400/60">
                        {" · "}{p.site.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                      </span>
                    )}
                  </div>
                  {/* Particularidade combinada com o cliente: aparece inteira,
                      sem truncar — instrução cortada pela metade é pior que
                      instrução nenhuma. */}
                  {p.obs && (
                    <div className="mt-1 flex items-start gap-1.5 rounded-md bg-amber-500/10 border border-amber-500/25 px-2 py-1">
                      <Info className="w-3 h-3 text-amber-400 flex-shrink-0 mt-0.5" />
                      <span className="text-[11px] text-amber-200/90 whitespace-pre-wrap">{p.obs}</span>
                    </div>
                  )}
                </Link>
                {ignorando === p.id ? (
                  /* Ignorar exige dizer POR QUÊ — é a diferença entre "faltou
                     faturar" e "decidimos não faturar" na conferência. */
                  <div className="flex items-center gap-2 flex-shrink-0 flex-wrap justify-end">
                    <input
                      value={motivoIgnorar}
                      onChange={(e) => setMotivoIgnorar(e.target.value)}
                      placeholder="Motivo (ex.: cortesia da renovação)"
                      autoFocus
                      className={`${input} w-56 text-xs`}
                    />
                    <button
                      onClick={() => ignorar(p.id)}
                      disabled={faturando || !motivoIgnorar.trim()}
                      className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-600/40 text-slate-200 hover:bg-slate-500/40 disabled:opacity-40"
                    >
                      Ignorar no mês
                    </button>
                    <button onClick={() => { setIgnorando(null); setMotivoIgnorar(""); }} className="text-slate-500 hover:text-white text-[11px]">
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="text-sm text-amber-400 font-medium">{brlFromCents(p.amountCents)}</span>
                    {/* Falar com o cliente sem sair da conferência: mandar o
                        Pix, avisar da nota. Abre a conversa DENTRO do GoHub
                        (inbox), não o WhatsApp externo — assim a conversa fica
                        no histórico do cliente. Vai no contato financeiro, ou
                        no decisor quando não há financeiro. */}
                    {p.whatsapp && (
                      <Link
                        href={`/whatsapp?abrir=${p.whatsapp}`}
                        title={`Conversar com ${p.contato ?? "o cliente"} no inbox`}
                        className="px-2 py-1 rounded-md text-[11px] font-medium text-green-400 bg-green-500/10 hover:bg-green-500/20 transition-colors"
                      >
                        💬
                      </Link>
                    )}
                    {/* Lançar só este contrato — quando o mês não fecha em bloco. */}
                    {p.doBling ? (
                      <span className="px-2 py-1 text-[11px] text-indigo-300/80" title="Este cliente é cobrado pelo Bling. A cobrança chega aqui pela sincronização.">
                        vem do Bling
                      </span>
                    ) : (
                      <button
                        onClick={() => faturar([p.id])}
                        disabled={faturando}
                        title={p.grupo ? `Lançar o boleto "${p.grupo}" inteiro` : "Lançar a cobrança deste contrato"}
                        className="px-2 py-1 rounded-md text-[11px] font-medium bg-white/5 text-slate-400 hover:bg-amber-500/15 hover:text-amber-300 disabled:opacity-40 transition-colors"
                      >
                        Faturar
                      </button>
                    )}
                    <button
                      onClick={() => { setIgnorando(p.id); setMotivoIgnorar(""); }}
                      disabled={faturando}
                      title="Não faturar este contrato nesta competência (com motivo)"
                      className="px-2 py-1 rounded-md text-[11px] text-slate-600 hover:text-slate-300 hover:bg-white/5 disabled:opacity-40 transition-colors"
                    >
                      Ignorar
                    </button>
                    <Link href={`/empresas/${p.clienteId}#financeiro`} className="text-slate-700 group-hover:text-indigo-400 transition-colors">
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* O que foi decidido NÃO faturar neste mês — visível e com motivo,
            senão a conferência não distingue esquecimento de decisão. */}
        {data.ignorados.length > 0 && (
          <div className="mt-3 pt-3 border-t border-[#1e2d45]">
            <button
              onClick={() => setMostrarIgnorados((v) => !v)}
              className="text-[11px] text-slate-500 hover:text-slate-300"
            >
              {`${mostrarIgnorados ? "▾" : "▸"} ${data.ignorados.length} contrato(s) ignorado(s) nesta competência · ${brlFromCents(
                data.ignorados.reduce((n, i) => n + i.amountCents, 0),
              )}`}
            </button>
            {mostrarIgnorados && (
              <div className="mt-2 space-y-1">
                {data.ignorados.map((i) => (
                  <div key={i.skipId} className="flex items-center justify-between gap-3 px-3 py-1.5 rounded-lg bg-white/[0.02]">
                    <div className="min-w-0">
                      <span className="text-xs text-slate-400">{i.cliente}</span>
                      <span className="text-xs text-slate-600"> · {i.label} · {brlFromCents(i.amountCents)}</span>
                      <div className="text-[11px] text-slate-500 truncate">
                        {i.reason ?? "sem motivo"}
                        {i.por && <span className="text-slate-700"> — {i.por}</span>}
                      </div>
                    </div>
                    <button
                      onClick={() => reverterIgnorado(i.skipId)}
                      disabled={faturando}
                      className="px-2 py-1 rounded-md text-[11px] text-emerald-400/80 hover:bg-emerald-500/10 disabled:opacity-40 flex-shrink-0"
                    >
                      voltar pra fila
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Vendas fechadas na competência */}
      <div className={card}>
        <div className="flex items-center justify-between mb-1 flex-wrap gap-2">
          <h2 className="text-white font-semibold text-sm flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-400" />
            Vendas fechadas no mês
          </h2>
          <span className="text-xs text-slate-500">
            {data.vendasDoMes.length} venda(s) · {brlFromCents(vendasFaturadasCents)} faturado
            {data.pontualAFaturarCents > 0 && (
              <> · <span className="text-amber-400">{brlFromCents(data.pontualAFaturarCents)} a faturar</span></>
            )}
          </span>
        </div>
        <p className="text-xs text-slate-600 mb-4">
          Fechadas nesta competência. Marcar “Faturado” na esteira gera a cobrança e soma em “Já faturado”.
        </p>

        {data.vendasDoMes.length === 0 ? (
          <p className="text-sm text-slate-600 py-4 text-center">Nenhuma venda fechada neste mês.</p>
        ) : (
          <div className="space-y-1 max-h-72 overflow-y-auto">
            {data.vendasDoMes.map((s) => (
              <div
                key={s.id}
                className="flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-white/[0.02]"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-slate-200 text-sm truncate">{s.title}</p>
                  <p className="text-slate-600 text-[11px] truncate">
                    {s.cliente ?? <span className="text-amber-500">sem cliente vinculado</span>}
                    {" · "}
                    {s.kind === "RECORRENTE" ? "Recorrente" : "Pontual"}
                  </p>
                </div>
                <span className="text-slate-300 text-sm font-medium shrink-0">
                  {brlFromCents(s.amountCents)}
                </span>
                <span className="shrink-0 w-28 text-right">
                  {s.pago ? (
                    <span className="text-[11px] text-emerald-400">✓ Pago</span>
                  ) : s.faturado ? (
                    <span className="text-[11px] text-sky-400">Faturado</span>
                  ) : s.marcadoSemCobranca ? (
                    <span className="text-[11px] text-amber-400" title="Marcado como faturado, mas sem cobrança — falta vincular o cliente">
                      ⚠ sem cobrança
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-600">A faturar</span>
                  )}
                </span>
                <Link
                  href="/financeiro/esteira"
                  className="shrink-0 text-slate-600 hover:text-indigo-400"
                  title="Abrir na esteira"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
