"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChartColumn, ExternalLink, RefreshCw } from "lucide-react";
import type { Atrasado, PainelTitulo, Semana, Soma } from "@/lib/bling-painel-calc";
import FinanceiroTabs from "../FinanceiroTabs";

interface Lista {
  at: string | null;
  error: string | null;
  resumo: { atrasado: Soma; ateFimDoMes: Soma; depois: Soma } | null;
}

export interface PainelData {
  conectado: boolean;
  podeAtualizar: boolean;
  vePagar: boolean;
  hoje: string;
  fimDoMes: string;
  receber: Lista;
  /** Nulo = quem está olhando não vê contas a pagar. */
  pagar: Lista | null;
  semanas: Semana[];
  atrasados: Atrasado[];
  aPagar: PainelTitulo[];
}

const card = "bg-[#0f1623] border border-[#1e2d45] rounded-xl p-5";
const ENTRA = "#338ced";
const SAI = "#e76624";
const LINHAS = 8;
const BLING = { receber: "https://www.bling.com.br/contas.receber.php", pagar: "https://www.bling.com.br/contas.pagar.php" };

// Sempre com centavos: é a conta que se confere com a tela do Bling.
const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dm = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
const contas = (n: number) => `${n} ${n === 1 ? "conta" : "contas"}`;

function Numero({ label, soma, alerta, vazio }: { label: string; soma: Soma | null | undefined; alerta?: boolean; vazio: string }) {
  const ruim = alerta && !!soma && soma.cents > 0;
  return (
    <div className={card}>
      <div className="flex items-center gap-1.5 text-slate-400 text-xs font-medium">
        {ruim && <AlertTriangle className="w-3.5 h-3.5 text-red-400" />}
        {label}
      </div>
      <div className={`mt-2 text-2xl font-bold tabular-nums ${ruim ? "text-red-400" : "text-white"}`}>
        {soma ? brl(soma.cents) : "—"}
      </div>
      <div className="mt-1 text-xs text-slate-500">{soma ? contas(soma.qtd) : vazio}</div>
    </div>
  );
}

function Barra({ cents, max, cor, rotulo }: { cents: number; max: number; cor: string; rotulo: string }) {
  return (
    <div className="flex items-center gap-2 h-5" title={`${rotulo}: ${brl(cents)}`}>
      {/* O trilho deixa 110px livres pro valor não sair do cartão na barra cheia. */}
      <div className="flex-1 flex items-center gap-2 min-w-0 pr-[110px]">
        <div
          className="h-3.5 rounded-r flex-shrink-0"
          style={{ width: cents > 0 ? `max(2px, ${(cents / max) * 100}%)` : 0, backgroundColor: cor }}
        />
        <span className="text-xs text-slate-300 tabular-nums whitespace-nowrap">{brl(cents)}</span>
      </div>
    </div>
  );
}

function LinkBling({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-xs text-indigo-400 hover:text-indigo-300 flex items-center gap-1">
      abrir no Bling <ExternalLink className="w-3 h-3" />
    </a>
  );
}

function VerTodos({ total, aberto, onClick }: { total: number; aberto: boolean; onClick: () => void }) {
  if (total <= LINHAS) return null;
  return (
    <button onClick={onClick} className="mt-3 text-xs text-indigo-400 hover:text-indigo-300">
      {aberto ? "Mostrar menos" : `Ver todos (${total})`}
    </button>
  );
}

export default function PainelFinanceiro({ data }: { data: PainelData }) {
  const router = useRouter();
  const [lendo, setLendo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [todosAtrasados, setTodosAtrasados] = useState(false);
  const [todosPagar, setTodosPagar] = useState(false);
  const { receber, pagar, hoje } = data;

  async function atualizar() {
    setLendo(true);
    setErro(null);
    try {
      const r = await fetch("/api/financeiro/painel", { method: "POST" });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(json.error ?? "Não consegui atualizar. Tente de novo.");
      router.refresh();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não consegui atualizar. Tente de novo.");
    } finally {
      setLendo(false);
    }
  }

  const quando = (at: string) =>
    new Date(at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const avisos = [
    erro,
    receber.error && `A receber: ${receber.error}${receber.at ? ` Mostrando os dados de ${quando(receber.at)}.` : ""}`,
    pagar?.error && `A pagar: ${pagar.error}${pagar.at ? ` Mostrando os dados de ${quando(pagar.at)}.` : ""}`,
  ].filter((x): x is string => !!x);

  const max = Math.max(1, ...data.semanas.flatMap((s) => [s.entraCents, s.saiCents ?? 0]));
  const temSai = data.semanas.some((s) => s.saiCents != null);

  return (
    <div className="p-6 space-y-6 overflow-y-auto">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-white font-bold text-xl flex items-center gap-2">
            <ChartColumn className="w-5 h-5 text-emerald-400" />
            Painel financeiro
          </h1>
          <p className="text-slate-500 text-sm mt-0.5">
            Contas em aberto no Bling. Para lançar, receber ou pagar, use o Bling.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {receber.at && <span className="text-xs text-slate-500">Atualizado em {quando(receber.at)}</span>}
          {data.conectado && data.podeAtualizar && (
            <button
              onClick={atualizar}
              disabled={lendo}
              className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${lendo ? "animate-spin" : ""}`} />
              {lendo ? "Lendo o Bling…" : "Atualizar"}
            </button>
          )}
        </div>
      </div>

      <FinanceiroTabs />

      {avisos.map((a) => (
        <div key={a} className="bg-amber-500/5 border border-amber-500/20 rounded-xl px-5 py-3 flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
          <span className="text-sm text-amber-200">{a}</span>
        </div>
      ))}

      {!data.conectado ? (
        <div className={card}>
          <p className="text-slate-300 text-sm">O Bling não está conectado nesta conta.</p>
          <Link href="/configuracoes?secao=integracoes-bling" className="text-sm text-indigo-400 hover:text-indigo-300 mt-2 inline-block">
            Abrir a conexão com o Bling
          </Link>
        </div>
      ) : (
        <>
          <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${data.vePagar ? "lg:grid-cols-4" : ""}`}>
            <Numero label="Atrasado a receber" soma={receber.resumo?.atrasado} alerta vazio="Ainda não lido do Bling" />
            <Numero label={`A receber até ${dm(data.fimDoMes)}`} soma={receber.resumo?.ateFimDoMes} vazio="Ainda não lido do Bling" />
            {pagar && (
              <>
                <Numero label="Atrasado a pagar" soma={pagar.resumo?.atrasado} alerta vazio="Ainda não lido do Bling" />
                <Numero label={`A pagar até ${dm(data.fimDoMes)}`} soma={pagar.resumo?.ateFimDoMes} vazio="Ainda não lido do Bling" />
              </>
            )}
          </div>

          {data.semanas.length > 0 && (
            <div className={card}>
              <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
                <h2 className="text-white font-semibold text-sm">{temSai ? "Entra e sai por semana" : "Entra por semana"}</h2>
                {temSai && (
                  <div className="flex items-center gap-4 text-xs text-slate-400">
                    <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: ENTRA }} /> Entra</span>
                    <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: SAI }} /> Sai</span>
                  </div>
                )}
              </div>
              <div className="space-y-4">
                {data.semanas.map((s) => {
                  const periodo = s.de === s.ate ? dm(s.de) : `${dm(s.de)} a ${dm(s.ate)}`;
                  return (
                    <div key={s.de} className="flex items-center gap-4">
                      <span className="w-24 flex-shrink-0 text-xs text-slate-400 tabular-nums">{periodo}</span>
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <Barra cents={s.entraCents} max={max} cor={ENTRA} rotulo={`Entra, ${periodo}`} />
                        {s.saiCents != null && <Barra cents={s.saiCents} max={max} cor={SAI} rotulo={`Sai, ${periodo}`} />}
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-slate-500 mt-4">Pelo vencimento, sem contar os atrasados.</p>
            </div>
          )}

          <div className={`grid grid-cols-1 gap-6 ${data.vePagar ? "lg:grid-cols-2" : ""}`}>
            <div className={card}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-white font-semibold text-sm flex items-center gap-2">
                  <ArrowDownLeft className="w-4 h-4 text-slate-400" /> Quem está atrasado
                </h2>
                <LinkBling href={BLING.receber} />
              </div>
              {data.atrasados.length === 0 ? (
                <p className="text-sm text-slate-500">{receber.resumo ? "Ninguém atrasado." : "Ainda não lido do Bling."}</p>
              ) : (
                <ul className="divide-y divide-[#1e2d45]">
                  {(todosAtrasados ? data.atrasados : data.atrasados.slice(0, LINHAS)).map((a) => (
                    <li key={a.contato} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <div className="text-sm text-white truncate">{a.contato}</div>
                        <div className="text-xs text-slate-500">
                          {a.qtd > 1 ? `${contas(a.qtd)}, desde ${dm(a.desde)}` : `venceu ${dm(a.desde)}`}
                          {a.desde.slice(0, 4) !== hoje.slice(0, 4) && `/${a.desde.slice(0, 4)}`}
                        </div>
                      </div>
                      <span className="text-sm font-medium text-red-300 tabular-nums whitespace-nowrap">{brl(a.cents)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <VerTodos total={data.atrasados.length} aberto={todosAtrasados} onClick={() => setTodosAtrasados((v) => !v)} />
            </div>

            {pagar && (
              <div className={card}>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-white font-semibold text-sm flex items-center gap-2">
                    <ArrowUpRight className="w-4 h-4 text-slate-400" /> Pagar primeiro
                  </h2>
                  <LinkBling href={BLING.pagar} />
                </div>
                {data.aPagar.length === 0 ? (
                  <p className="text-sm text-slate-500">{pagar.resumo ? "Nada em aberto." : "Ainda não lido do Bling."}</p>
                ) : (
                  <ul className="divide-y divide-[#1e2d45]">
                    {(todosPagar ? data.aPagar : data.aPagar.slice(0, LINHAS)).map((t) => {
                      const atrasada = t.dia < hoje;
                      return (
                        <li key={t.blingId} className="flex items-center justify-between gap-3 py-2">
                          <div className="min-w-0">
                            <div className="text-sm text-white truncate">{t.contato}</div>
                            <div className="text-xs text-slate-500 truncate">
                              <span className={atrasada ? "text-red-400" : t.dia === hoje ? "text-amber-400" : ""}>
                                {atrasada ? `atrasada, venceu ${dm(t.dia)}` : t.dia === hoje ? "vence hoje" : `vence ${dm(t.dia)}`}
                              </span>
                              {t.descricao && ` · ${t.descricao}`}
                            </div>
                          </div>
                          <span className={`text-sm font-medium tabular-nums whitespace-nowrap ${atrasada ? "text-red-300" : "text-slate-200"}`}>
                            {brl(t.openCents)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <VerTodos total={data.aPagar.length} aberto={todosPagar} onClick={() => setTodosPagar((v) => !v)} />
                <p className="text-xs text-slate-500 mt-3">Só administrador vê as contas a pagar.</p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
