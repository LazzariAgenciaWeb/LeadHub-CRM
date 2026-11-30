"use client";

import { useState } from "react";
import type { ClientReport, ReportTask, ReportEsperando } from "@/lib/client-report";
import { formatMinutos } from "@/lib/work-time-format";

// Tela do relatório mensal em linguagem de cliente: o que fizemos, em que
// etapa do projeto, o que está esperando ele e os pedidos (chamados) do mês.
// Clicar numa tarefa abre a leitura completa (descritivo, checklist, andamento).
// Usada no portal logado e no link público — `mesHref` monta a troca de mês.

const TZ = "America/Sao_Paulo";
const fmtDia = (s: string) => new Date(s).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TZ });
const fmtData = (s: string) => new Date(s).toLocaleDateString("pt-BR", { day: "2-digit", month: "long", timeZone: TZ });
const diasDesde = (s: string) => Math.max(0, Math.floor((Date.now() - new Date(s).getTime()) / 86400000));
const diasEntre = (a: string, b: string) => Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000));
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

const STATUS_TXT = { feito: "Feito", fazendo: "Fazendo", esperando: "Esperando você" } as const;

const ESPERA_TXT: Record<ReportEsperando["tipo"], { rotulo: string; botao: string }> = {
  aprovacao:   { rotulo: "Aprovar peça",        botao: "Ver e aprovar" },
  retorno:     { rotulo: "Precisamos do seu retorno", botao: "" },
  confirmacao: { rotulo: "Confirmar se ficou certo", botao: "Confirmar" },
};

function haDias(s: string) {
  const d = diasDesde(s);
  return d === 0 ? "desde hoje" : d === 1 ? "há 1 dia" : `há ${d} dias`;
}

export default function ClientReportView({ data, mesHref }: { data: ClientReport; mesHref: string }) {
  const [aberta, setAberta] = useState<ReportTask | null>(null);
  const { resumo } = data;
  const total = resumo.feitas + resumo.chamadosResolvidos;
  const vazio = data.projetos.every((p) => p.etapas.every((e) => e.tarefas.length === 0)) && data.chamados.length === 0;

  return (
    <div className="crp">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      <div className="crp-top">
        <div>
          <div className="crp-eyebrow">{data.cliente} · relatório de {data.mesRotulo}</div>
          <h1 className="crp-h1">
            {total > 0
              ? <>Em {data.mesNome}, cuidamos de {plural(total, "coisa", "coisas")} para o seu negócio</>
              : data.mesCorrente && resumo.fazendo > 0
                ? <>Em {data.mesNome}, estamos trabalhando em {plural(resumo.fazendo, "coisa", "coisas")} para você</>
                : <>Ainda não há entregas registradas em {data.mesNome}</>}
          </h1>
        </div>
        <form method="get" action={mesHref} className="crp-mes">
          <select name="mes" defaultValue={data.mes} onChange={(e) => e.currentTarget.form?.submit()} aria-label="Mês do relatório">
            {data.opcoesMes.map((o) => <option key={o.valor} value={o.valor}>{o.rotulo}</option>)}
          </select>
          <noscript><button type="submit">Ver</button></noscript>
        </form>
      </div>

      {data.esperando.length > 0 && (
        <section className="crp-espera">
          <h2>⏳ {data.mesCorrente ? "Para avançarmos" : "Hoje, para avançarmos"}, precisamos de você em {plural(data.esperando.length, "coisa", "coisas")}</h2>
          <ul>
            {data.esperando.map((e, i) => (
              <li key={i}>
                <div className="crp-espera-txt">
                  <b>{e.titulo}</b>
                  <span>{ESPERA_TXT[e.tipo].rotulo}{e.contexto ? ` · ${e.contexto}` : ""} · aguardando {haDias(e.desde)}</span>
                </div>
                {e.url && ESPERA_TXT[e.tipo].botao && <a className="crp-btn" href={e.url}>{ESPERA_TXT[e.tipo].botao}</a>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="crp-kpis">
        <div className="crp-kpi"><b>{resumo.feitas}</b><span>{resumo.feitas === 1 ? "entrega feita" : "entregas feitas"}</span></div>
        {data.mesCorrente && <div className="crp-kpi"><b>{resumo.fazendo}</b><span>em andamento agora</span></div>}
        <div className="crp-kpi"><b>{resumo.chamadosResolvidos}</b><span>{resumo.chamadosResolvidos === 1 ? "pedido resolvido" : "pedidos resolvidos"}</span></div>
        {resumo.minutos > 0 && <div className="crp-kpi"><b>≈ {formatMinutos(resumo.minutos)}</b><span>de trabalho no que ficou pronto</span></div>}
      </div>

      {resumo.minutos > 0 && resumo.porArea.length > 0 && (
        <section className="crp-tempo">
          <h2>Onde foi o tempo</h2>
          <ul>
            {resumo.porArea.map((a) => (
              <li key={a.nome}>
                <span className="nm">{a.nome}</span>
                <span className="bar"><i style={{ width: `${Math.max(4, Math.round((a.minutos / resumo.porArea[0].minutos) * 100))}%` }} /></span>
                <span className="v">≈ {formatMinutos(a.minutos)}</span>
              </li>
            ))}
          </ul>
          <p>Tempo estimado pela média de cada tipo de trabalho, para você ter uma ideia do esforço. Não é um controle de horas.</p>
        </section>
      )}

      {vazio && <p className="crp-vazio">Nada registrado neste mês. Escolha outro mês acima para ver o histórico.</p>}

      {data.projetos.map((p) => {
        const comTarefas = p.etapas.filter((e) => e.tarefas.length > 0);
        const numeradas = p.etapas.filter((e) => e.numero > 0);
        if (comTarefas.length === 0 && numeradas.length === 0) return null;
        return (
          <section key={p.id} className="crp-proj">
            <h2 className="crp-h2">{p.nome}</h2>

            {numeradas.length > 1 && (
              <ol className="crp-etapas" aria-label="Etapas do projeto">
                {numeradas.map((e) => (
                  <li key={e.id} className={e.situacao}>
                    <span className="dot">{e.situacao === "concluida" ? "✓" : e.numero}</span>
                    <span className="nm">{e.nome}</span>
                  </li>
                ))}
              </ol>
            )}

            {comTarefas.length === 0 ? (vazio ? null :
              <p className="crp-vazio">Nenhuma entrega deste projeto em {data.mesNome}.</p>
            ) : comTarefas.map((e) => (
              <div key={e.id} className="crp-etapa">
                <div className="crp-etapa-h">
                  {e.numero > 0 && <span className="crp-etapa-n">Etapa {e.numero}</span>}
                  <b>{e.nome}</b>
                  {e.situacao === "atual" && e.numero > 0 && <span className="crp-tag atual">etapa atual</span>}
                  {e.situacao === "concluida" && <span className="crp-tag ok">concluída</span>}
                  {e.minutos > 0 && <span className="crp-etapa-t">≈ {formatMinutos(e.minutos)}</span>}
                </div>
                <ul className="crp-lista">
                  {e.tarefas.map((t) => (
                    <li key={t.id}>
                      <button type="button" onClick={() => setAberta(t)}>
                        <span className={`crp-ic ${t.status}`} aria-hidden="true">{t.status === "feito" ? "✓" : t.status === "esperando" ? "!" : "•"}</span>
                        <span className="crp-tx">
                          <b>{t.titulo}</b>
                          <span>
                            {t.status === "feito" && t.concluidaEm
                              ? `Concluído em ${fmtData(t.concluidaEm)}`
                              : t.prazo ? `Previsto para ${fmtData(t.prazo)}` : "Em andamento"}
                            {t.feito.length > 0 && ` · ${plural(t.feito.length, "passo feito", "passos feitos")}`}
                            {t.minutos ? ` · ≈ ${formatMinutos(t.minutos)}` : ""}
                          </span>
                        </span>
                        <span className={`crp-st ${t.status}`}>{STATUS_TXT[t.status]}</span>
                        <span className="crp-chev" aria-hidden="true">›</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        );
      })}

      {data.chamados.length > 0 && (
        <section className="crp-proj">
          <h2 className="crp-h2">Seus pedidos</h2>
          <p className="crp-sub">Chamados que você abriu ou que resolvemos em {data.mesNome}.</p>
          <ul className="crp-lista">
            {data.chamados.map((c) => {
              const corpo = (
                <>
                  <span className={`crp-ic ${c.resolvidoEm ? "feito" : "fazendo"}`} aria-hidden="true">{c.resolvidoEm ? "✓" : "•"}</span>
                  <span className="crp-tx">
                    <b>Você pediu: {c.titulo}</b>
                    <span>
                      Aberto em {fmtDia(c.abertoEm)}
                      {c.resolvidoEm
                        ? ` · resolvido ${diasEntre(c.abertoEm, c.resolvidoEm) === 0 ? "no mesmo dia" : `em ${plural(diasEntre(c.abertoEm, c.resolvidoEm), "dia", "dias")}`}`
                        : " · estamos cuidando"}
                      {c.etapa ? ` · ${c.etapa}` : c.projeto ? ` · ${c.projeto}` : ""}
                    </span>
                  </span>
                  <span className={`crp-st ${c.resolvidoEm ? "feito" : "fazendo"}`}>{c.resolvidoEm ? "Resolvido" : "Fazendo"}</span>
                  {c.url && <span className="crp-chev" aria-hidden="true">›</span>}
                </>
              );
              return <li key={c.id}>{c.url ? <a href={c.url}>{corpo}</a> : <div className="crp-row">{corpo}</div>}</li>;
            })}
          </ul>
        </section>
      )}

      {aberta && <TarefaModal t={aberta} onClose={() => setAberta(null)} />}
    </div>
  );
}

function TarefaModal({ t, onClose }: { t: ReportTask; onClose: () => void }) {
  return (
    <div className="crp-ov" role="dialog" aria-modal="true" aria-label={t.titulo} onClick={onClose}>
      <div className="crp-md" onClick={(e) => e.stopPropagation()}>
        <div className="crp-md-h">
          <div>
            <div className="crp-eyebrow">{[t.projeto, t.etapa].filter(Boolean).join(" · ")}</div>
            <h3>{t.titulo}</h3>
            <div className="crp-md-meta">
              <span className={`crp-st ${t.status}`}>{STATUS_TXT[t.status]}</span>
              {t.inicio && <span>Início {fmtData(t.inicio)}</span>}
              {t.status === "feito" && t.concluidaEm
                ? <span>Concluído em {fmtData(t.concluidaEm)}</span>
                : t.prazo && <span>Previsto para {fmtData(t.prazo)}</span>}
              {t.minutos ? <span>≈ {formatMinutos(t.minutos)} de trabalho</span> : null}
            </div>
          </div>
          <button type="button" className="crp-x" onClick={onClose} aria-label="Fechar">×</button>
        </div>

        {t.resumo && (
          <div className="crp-md-sec crp-resumo">
            <h4>Em poucas palavras</h4>
            <p className="crp-pre">{t.resumo}</p>
          </div>
        )}

        {t.descricao && (
          <div className="crp-md-sec">
            <h4>{t.resumo ? "Detalhes" : "Sobre esta entrega"}</h4>
            <p className="crp-pre">{t.descricao}</p>
          </div>
        )}

        {t.feito.length > 0 && (
          <div className="crp-md-sec">
            <h4>O que fizemos</h4>
            <ul className="crp-check">{t.feito.map((x, i) => <li key={i}><span className="ok">✓</span>{x}</li>)}</ul>
          </div>
        )}

        {t.pendente.length > 0 && (
          <div className="crp-md-sec">
            <h4>Próximos passos</h4>
            <ul className="crp-check">{t.pendente.map((x, i) => <li key={i}><span className="pd">○</span>{x}</li>)}</ul>
          </div>
        )}

        {t.atualizacoes.length > 0 && (
          <div className="crp-md-sec">
            <h4>Andamento</h4>
            <ul className="crp-upd">
              {t.atualizacoes.map((u, i) => (
                <li key={i} className={u.doCliente ? "cli" : ""}>
                  <small>{fmtData(u.em)}{u.doCliente ? " · você" : ""}</small>
                  <p className="crp-pre">{u.texto}</p>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!t.resumo && !t.descricao && t.feito.length === 0 && t.atualizacoes.length === 0 && (
          <p className="crp-vazio">Esta entrega ainda não tem um descritivo detalhado.</p>
        )}

        {t.aprovarUrl && <a className="crp-btn wide" href={t.aprovarUrl}>Ver e aprovar</a>}
      </div>
    </div>
  );
}

const CSS = `
.crp{--c-ink:#F3F5FA;--c-ink2:#AFB6C6;--c-ink3:#7C8496;--c-line:rgba(255,255,255,.09);--c-card:rgba(255,255,255,.035);
  --c-ok:#4FD1A0;--c-warn:#F5B564;--c-acc:var(--brand,#7A8CFF);color:var(--c-ink);font-family:inherit;line-height:1.5}
.crp *{box-sizing:border-box}
.crp-top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:18px}
.crp-eyebrow{font-size:12px;color:var(--c-ink3)}
.crp-h1{font-size:clamp(20px,2.6vw,26px);line-height:1.3;font-weight:600;margin:6px 0 0;max-width:640px;letter-spacing:-.01em}
.crp-mes select{background:#0f1422;border:1px solid var(--c-line);color:var(--c-ink);border-radius:10px;padding:8px 10px;font-size:13px;font-family:inherit}
.crp-espera{border:1px solid rgba(245,181,100,.4);background:rgba(245,181,100,.07);border-radius:16px;padding:14px 16px;margin-bottom:18px}
.crp-espera h2{font-size:15px;font-weight:600;margin:0 0 10px;color:#FBD9A8}
.crp-espera ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.crp-espera li{display:flex;align-items:center;gap:12px;justify-content:space-between;padding:10px 12px;border-radius:12px;background:rgba(0,0,0,.18)}
.crp-espera-txt{display:flex;flex-direction:column;min-width:0}
.crp-espera-txt b{font-size:14px;font-weight:600}
.crp-espera-txt span{font-size:12px;color:var(--c-ink2)}
.crp-btn{flex-shrink:0;display:inline-block;text-decoration:none;background:var(--c-acc);color:var(--on-accent,#fff);font-weight:600;font-size:13px;padding:8px 14px;border-radius:10px}
.crp-btn.wide{display:block;text-align:center;margin-top:16px;padding:12px}
.crp-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:22px}
.crp-kpi{background:var(--c-card);border:1px solid var(--c-line);border-radius:14px;padding:14px 16px}
.crp-kpi b{display:block;font-size:26px;font-weight:600;line-height:1.1}
.crp-kpi span{font-size:12px;color:var(--c-ink3)}
.crp-tempo{background:var(--c-card);border:1px solid var(--c-line);border-radius:14px;padding:16px 18px;margin:-8px 0 22px}
.crp-tempo h2{font-size:14px;font-weight:600;margin:0 0 10px}
.crp-tempo ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.crp-tempo li{display:grid;grid-template-columns:minmax(110px,190px) 1fr auto;gap:12px;align-items:center;font-size:13px}
.crp-tempo .nm{color:var(--c-ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crp-tempo .bar{height:8px;border-radius:99px;background:rgba(255,255,255,.06);overflow:hidden}
.crp-tempo .bar i{display:block;height:100%;border-radius:99px;background:var(--c-acc)}
.crp-tempo .v{font-variant-numeric:tabular-nums;color:var(--c-ink)}
.crp-tempo p{margin:10px 0 0;font-size:11.5px;color:var(--c-ink3)}
.crp-etapa-t{margin-left:auto;font-size:12px;color:var(--c-ink3);font-variant-numeric:tabular-nums}
.crp-resumo{background:rgba(122,140,255,.07);border:1px solid rgba(122,140,255,.18);border-radius:12px;padding:12px 14px}
.crp-proj{margin-bottom:26px}
.crp-h2{font-size:17px;font-weight:600;margin:0 0 10px}
.crp-sub{font-size:12px;color:var(--c-ink3);margin:-6px 0 10px}
.crp-etapas{list-style:none;display:flex;gap:6px;flex-wrap:wrap;padding:0;margin:0 0 14px}
.crp-etapas li{display:flex;align-items:center;gap:6px;padding:5px 10px 5px 5px;border-radius:999px;border:1px solid var(--c-line);font-size:12px;color:var(--c-ink3)}
.crp-etapas .dot{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:700;background:rgba(255,255,255,.07)}
.crp-etapas .concluida{color:var(--c-ink2)}
.crp-etapas .concluida .dot{background:rgba(79,209,160,.18);color:var(--c-ok)}
.crp-etapas .atual{border-color:var(--c-acc);color:var(--c-ink)}
.crp-etapas .atual .dot{background:var(--c-acc);color:var(--on-accent,#fff)}
.crp-etapa{margin-bottom:14px}
.crp-etapa-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;font-size:13px}
.crp-etapa-n{color:var(--c-ink3)}
.crp-tag{font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid var(--c-line);color:var(--c-ink2)}
.crp-tag.atual{border-color:var(--c-acc);color:var(--c-acc)}
.crp-tag.ok{border-color:rgba(79,209,160,.4);color:var(--c-ok)}
.crp-lista{list-style:none;margin:0;padding:0;border:1px solid var(--c-line);border-radius:14px;overflow:hidden}
.crp-lista li+li{border-top:1px solid var(--c-line)}
.crp-lista button,.crp-lista a,.crp-row{all:unset;box-sizing:border-box;width:100%;display:flex;align-items:center;gap:12px;padding:12px 14px;cursor:pointer;background:var(--c-card)}
.crp-row{cursor:default}
.crp-lista button:hover,.crp-lista a:hover{background:rgba(255,255,255,.06)}
.crp-lista button:focus-visible,.crp-lista a:focus-visible{outline:2px solid var(--c-acc);outline-offset:-2px}
.crp-ic{flex-shrink:0;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-size:13px;font-weight:700}
.crp-ic.feito{background:rgba(79,209,160,.15);color:var(--c-ok)}
.crp-ic.fazendo{background:rgba(122,140,255,.15);color:#A9B5FF}
.crp-ic.esperando{background:rgba(245,181,100,.15);color:var(--c-warn)}
.crp-tx{flex:1;min-width:0;display:flex;flex-direction:column}
.crp-tx b{font-size:14px;font-weight:500;color:var(--c-ink)}
.crp-tx span{font-size:12px;color:var(--c-ink3)}
.crp-st{flex-shrink:0;font-size:12px;font-weight:600}
.crp-st.feito{color:var(--c-ok)}.crp-st.fazendo{color:#A9B5FF}.crp-st.esperando{color:var(--c-warn)}
.crp-chev{color:var(--c-ink3);font-size:18px}
.crp-vazio{font-size:13px;color:var(--c-ink3);margin:0 0 16px}
.crp-ov{position:fixed;inset:0;z-index:80;background:rgba(3,4,8,.72);display:flex;align-items:flex-end;justify-content:center;padding:0}
@media (min-width:640px){.crp-ov{align-items:center;padding:24px}}
.crp-md{width:100%;max-width:620px;max-height:88vh;overflow:auto;background:#0d111c;border:1px solid var(--c-line);border-radius:20px 20px 0 0;padding:20px}
@media (min-width:640px){.crp-md{border-radius:20px;padding:24px}}
.crp-md-h{display:flex;justify-content:space-between;gap:12px}
.crp-md-h h3{font-size:19px;font-weight:600;margin:4px 0 8px;line-height:1.3}
.crp-md-meta{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:var(--c-ink3)}
.crp-x{all:unset;cursor:pointer;font-size:26px;line-height:1;color:var(--c-ink3);padding:0 4px;height:fit-content}
.crp-md-sec{margin-top:18px}
.crp-md-sec h4{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--c-ink3);margin:0 0 8px;font-weight:600}
.crp-pre{white-space:pre-wrap;word-break:break-word;font-size:14px;color:var(--c-ink2);margin:0}
.crp-check{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;font-size:14px;color:var(--c-ink2)}
.crp-check li{display:flex;gap:8px}
.crp-check .ok{color:var(--c-ok)}.crp-check .pd{color:var(--c-ink3)}
.crp-upd{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.crp-upd li{padding:10px 12px;border-radius:12px;background:var(--c-card);border:1px solid var(--c-line)}
.crp-upd li.cli{border-color:color-mix(in srgb,var(--c-acc) 40%,transparent)}
.crp-upd small{display:block;font-size:11px;color:var(--c-ink3);margin-bottom:3px}
`;
