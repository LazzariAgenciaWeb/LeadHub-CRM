"use client";

import { RichMessageBody } from "@/components/RichMessageBody";
import { useEffect, useState } from "react";
import type { PanelTask, PanelMat, PanelStep } from "./ClientProjectPanel";
import TaskRespond from "./TaskRespond";
import { DescricaoView } from "@/components/DescricaoRich";

/**
 * Andamento em Gantt (client): tarefas agrupadas por etapa viram barras no tempo,
 * posicionadas pelas datas de início/fim, com linha "HOJE". Clicar numa tarefa
 * abre um modal com descrição, checklist, comentários, anexos e caixa de resposta.
 * Tarefas sem data aparecem na linha com "a combinar" (não somem).
 */

const DAY = 86_400_000;
const MONTHS = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];
const GROUP_COLORS = ["#0EA5E9", "#8B5CF6", "#F97316", "#10B981", "#EC4899", "#6E86FF"];
const KIND_LABEL: Record<string, string> = { DOCUMENTO: "Documento", REUNIAO: "Reunião", APOIO: "Apoio", LINK: "Link", ANEXO: "Anexo" };
const catOf = (kind: string) => (kind === "DOCUMENTO" ? "doc" : kind === "LINK" || kind === "ANEXO" ? "link" : "video");
const fmtDM = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
const ms = (d: Date | null) => (d ? new Date(d).getTime() : null);

const STATUS_LABEL: Record<string, string> = { done: "Concluído", wait: "Aguardando você", late: "Atrasado", exec: "Em execução", todo: "A fazer" };
const STATUS_COLOR: Record<string, string> = { done: "#10B981", wait: "#F5B564", late: "#F87171", exec: "#6E86FF", todo: "#4B5563" };

const IconDoc = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></svg>;
const IconPlayS = <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8L7 4Z" /></svg>;
const IconLink = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M9 15 15 9M10.5 6.5 12 5a4 4 0 0 1 6 6l-1.5 1.5M13.5 17.5 12 19a4 4 0 0 1-6-6l1.5-1.5" /></svg>;
const IconExt = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></svg>;
const IconX = <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12" /></svg>;
const IconChkS = <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path d="M20 6 9 17l-5-5" /></svg>;
const IconPlayBig = <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: 3 }}><path d="M7 4v16l13-8L7 4Z" /></svg>;
const IconDocBig = <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></svg>;
const IconLinkBig = <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M9 15 15 9M10.5 6.5 12 5a4 4 0 0 1 6 6l-1.5 1.5M13.5 17.5 12 19a4 4 0 0 1-6-6l1.5-1.5" /></svg>;

type Span = { s: number; e: number } | null;
const spanOf = (t: PanelTask): Span => {
  const s = ms(t.startDate), e = ms(t.dueDate);
  if (s != null && e != null) return { s: Math.min(s, e), e: Math.max(s, e) };
  if (e != null) return { s: e, e };
  if (s != null) return { s, e: s };
  return null;
};

function statusOf(t: PanelTask, now: number): keyof typeof STATUS_LABEL {
  if (t.done) return "done";
  if (t.awaitingClient) return "wait";
  const e = ms(t.dueDate);
  if (e != null && e < now) return "late";
  const s = ms(t.startDate);
  if (s != null && s <= now) return "exec";
  return "todo";
}

type Group = { key: string; label: string; tasks: PanelTask[] };

// Andamento é gravado em UTC — formata no fuso de Brasília.
const fmtDataHora = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });

const ATTACH_LABEL: Record<string, string> = {
  nova: "Nova", aguardando: "Aguardando sua aprovação", alteracao: "Em alteração", aprovada: "Aprovada", reprovada: "Reprovada",
};

// Arte/arquivo no painel do cliente: miniatura, status de aprovação e a
// descrição que a equipe escreveu.
function ClientFileCard({ a, url, dl }: {
  a: { id: string; fileName: string; mimeType: string; status?: string; note?: string };
  url: string;
  dl: string;
}) {
  const isImage = /^image\/(png|jpe?g|gif|webp|avif)$/i.test(a.mimeType);
  const st = a.status && ATTACH_LABEL[a.status] ? a.status : null;
  // Versão que voltou pra ajuste: o pedido vai EM CIMA e a miniatura fica
  // apagada — pro cliente não confundir com a versão nova que vai aprovar.
  const rej = st === "alteracao" || st === "reprovada";
  return (
    <div className="cfwrap">
      {rej && (
        <div className={`cfreq ${st === "reprovada" ? "rep" : ""}`}>
          <b>{st === "reprovada" ? "✕ Reprovada" : "✎ Pedido de alteração"}</b>
          {a.note?.trim() || "Ajuste pedido nesta versão."}
        </div>
      )}
      <div className={`cfile ${rej ? "rej" : ""}`}>
        <a className="cfthumb" href={url} target="_blank" rel="noopener noreferrer" title={a.fileName}>
          {isImage
            ? <img src={`${url}${url.includes("?") ? "&" : "?"}v=thumb`} alt={a.fileName} loading="lazy" />
            : <span className="cfic">📄</span>}
          {rej && <span className={`rib ${st === "reprovada" ? "rep" : ""}`}>{st === "reprovada" ? "REPROVADA" : "VERSÃO ANTIGA"}</span>}
        </a>
        <div className="cfb">
          <a className="cfn" href={url} target="_blank" rel="noopener noreferrer" title={a.fileName}>{a.fileName}</a>
          {st && <span className={`cst ${st}`}><i />{ATTACH_LABEL[st]}</span>}
          {a.note && !rej && <span className="cfnote">“{a.note}”</span>}
          <a className="cfdl" href={dl}>⬇ Baixar</a>
        </div>
      </div>
    </div>
  );
}

export default function ServiceGantt({ tasks, materials, serviceSteps = [], projectId = "", token = "" }: { tasks: PanelTask[]; materials: PanelMat[]; serviceSteps?: PanelStep[]; projectId?: string; token?: string }) {
  // URL da imagem inline do descritivo — pública via ?t=token (painel do cliente).
  const descMediaUrl = (mid: string) => `/api/projetos/${projectId}/materiais/${mid}/media?t=${encodeURIComponent(token)}`;
  // Arquivo de tarefa (MinIO) — rota própria do painel do cliente.
  const fileUrl = (fid: string, download = false) => {
    const q = new URLSearchParams();
    if (token) q.set("t", token);
    if (download) q.set("download", "1");
    const qs = q.toString();
    return `/api/projetos/${projectId}/arquivos/${fid}${qs ? `?${qs}` : ""}`;
  };
  const [openId, setOpenId] = useState<string | null>(null);
  const [view, setView] = useState<"lista" | "cronograma">("lista");
  const now = Date.now();

  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenId(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId]);

  // materiais por tarefa
  const matsByTask = new Map<string, PanelMat[]>();
  for (const m of materials) {
    if (!m.taskId) continue;
    const a = matsByTask.get(m.taskId) ?? [];
    a.push(m); matsByTask.set(m.taskId, a);
  }

  // grupos: primeiro os serviços na ordem definida (mesmo vazios, pra mostrar a
  // sequência); tarefas sem serviço caem em grupos por etapa livre, no fim.
  const svcGroups: Group[] = serviceSteps
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((s) => ({ key: `svc:${s.id}`, label: s.name, tasks: [] as PanelTask[] }));
  const svcByKey = new Map(svcGroups.map((g) => [g.key, g]));

  const fbOrder: string[] = [];
  const fbMap = new Map<string, Group>();
  for (const t of tasks) {
    const svcKey = t.projectServiceId ? `svc:${t.projectServiceId}` : null;
    if (svcKey && svcByKey.has(svcKey)) { svcByKey.get(svcKey)!.tasks.push(t); continue; }
    const sk = t.stage?.trim() || "";
    const fk = `stg:${sk}`;
    if (!fbMap.has(fk)) { fbMap.set(fk, { key: fk, label: sk || "Atividades", tasks: [] }); fbOrder.push(fk); }
    fbMap.get(fk)!.tasks.push(t);
  }
  const allGroups: Group[] = [...svcGroups, ...fbOrder.map((k) => fbMap.get(k)!)];

  // índice/rótulo do grupo de cada tarefa (usado no modal)
  const taskGroup = new Map<string, { idx: number; label: string }>();
  allGroups.forEach((g, gi) => g.tasks.forEach((t) => taskGroup.set(t.id, { idx: gi, label: g.label })));

  // anexos de todas as tarefas, na ordem da sequência — pôsteres abaixo do Gantt
  const taskMats = allGroups
    .flatMap((g) => g.tasks)
    .flatMap((t) => (matsByTask.get(t.id) ?? []).map((m) => ({ m, taskTitle: t.title })));

  // eixo de tempo
  const spans = tasks.map(spanOf).filter((x): x is { s: number; e: number } => !!x);
  const hasDates = spans.length > 0;
  let minT = 0, maxT = 0, range = 1;
  if (hasDates) {
    minT = Math.min(...spans.map((x) => x.s), now);
    maxT = Math.max(...spans.map((x) => x.e), now);
    if (maxT - minT < 7 * DAY) { const mid = (minT + maxT) / 2; minT = mid - 7 * DAY; maxT = mid + 7 * DAY; }
    const pad = (maxT - minT) * 0.03;
    minT -= pad; maxT += pad;
    range = maxT - minT;
  }
  const frac = (t: number) => (t - minT) / range;

  const months: { label: string; leftPct: number; widthPct: number }[] = [];
  if (hasDates) {
    const start = new Date(minT); start.setDate(1); start.setHours(0, 0, 0, 0);
    let cur = start.getTime();
    while (cur < maxT) {
      const nx = new Date(cur); nx.setMonth(nx.getMonth() + 1);
      const segS = Math.max(cur, minT), segE = Math.min(nx.getTime(), maxT);
      months.push({ label: MONTHS[new Date(cur).getMonth()], leftPct: frac(segS) * 100, widthPct: ((segE - segS) / range) * 100 });
      cur = nx.getTime();
    }
  }

  const openTask = openId ? tasks.find((t) => t.id === openId) ?? null : null;

  function Bar({ t }: { t: PanelTask }) {
    const sp = spanOf(t);
    if (!sp) return <span className="gnodate">a combinar</span>;
    const st = statusOf(t, now);
    const left = frac(sp.s) * 100;
    const width = Math.max(((sp.e - sp.s) / range) * 100, 1.4);
    return <div className={`gbar ${st}`} style={{ left: `${left}%`, width: `${width}%` }}>{st === "exec" && <i />}</div>;
  }

  function MatPoster({ m, taskTitle }: { m: PanelMat; taskTitle: string }) {
    const cat = catOf(m.kind);
    const cover = (
      <div className="acov">
        <span className="akt">{KIND_LABEL[m.kind] ?? m.kind}</span>
        {cat === "video" ? <span className="aplay">{IconPlayBig}</span> : <span className="aic">{cat === "doc" ? IconDocBig : IconLinkBig}</span>}
      </div>
    );
    const body = (
      <div className="abody">
        <div className="atitle">{m.title}</div>
        <div className="asub">{taskTitle}</div>
      </div>
    );
    // Com link externo → abre direto. Só documento/ata → abre o modal da tarefa.
    if (m.url) {
      return <a className={`aposter ${cat}`} href={m.url} target="_blank" rel="noreferrer">{cover}{body}</a>;
    }
    return <div className={`aposter ${cat}`} role="button" onClick={() => m.taskId && setOpenId(m.taskId)}>{cover}{body}</div>;
  }

  function MatRow({ m }: { m: PanelMat }) {
    const cat = catOf(m.kind);
    return (
      <div className={`tkmat ${cat}`}>
        <span className="ic">{cat === "video" ? IconPlayS : cat === "doc" ? IconDoc : IconLink}</span>
        <div className="mt">
          <div className="mtt">{m.title}</div>
          <div className="mtk">{KIND_LABEL[m.kind] ?? m.kind}</div>
          {m.docHtml && (
            <details className="tkexp">
              <summary className="go">Ver documento</summary>
              <div className="doc" dangerouslySetInnerHTML={{ __html: m.docHtml }} />
            </details>
          )}
          {m.ata && (
            <details className="tkexp">
              <summary className="go">Ata da reunião</summary>
              <p className="ata">{m.ata}</p>
            </details>
          )}
        </div>
        {m.url && <a className="go" href={m.url} target="_blank" rel="noreferrer">{cat === "video" ? "Assistir" : "Abrir"} {IconExt}</a>}
      </div>
    );
  }

  return (
    <>
      <div className="vtoggle">
        <button className={view === "lista" ? "on" : ""} onClick={() => setView("lista")}>☰ Lista</button>
        <button className={view === "cronograma" ? "on" : ""} onClick={() => setView("cronograma")}>📅 Cronograma</button>
      </div>

      {view === "lista" && (
        <div className="glist">
          {allGroups.map((g, gi) => {
            const total = g.tasks.length;
            const done = g.tasks.filter((t) => t.done).length;
            const overdue = g.tasks.filter((t) => !t.done && t.dueDate && new Date(t.dueDate).getTime() < now).length;
            const tag = total === 0 ? "a iniciar" : done === total ? "concluída" : overdue > 0 ? `${overdue} em atraso` : `${done}/${total}`;
            const color = GROUP_COLORS[gi % GROUP_COLORS.length];
            return (
              <div key={g.key}>
                <div className="ggrp">
                  <span className="pb" style={{ background: color }}>{String(gi + 1).padStart(2, "0")}</span>
                  <span className="gt">{g.label}</span>
                  <span className="tagm">{tag}</span>
                </div>
                {total === 0 && <div className="gl-empty">nenhuma tarefa ainda</div>}
                {g.tasks.map((t) => {
                  const st = statusOf(t, now);
                  const sp = spanOf(t);
                  const dstr = sp
                    ? (t.startDate && t.dueDate ? `${fmtDM(new Date(t.startDate))}–${fmtDM(new Date(t.dueDate))}` : fmtDM(new Date((t.dueDate ?? t.startDate)!)))
                    : "";
                  const mats = matsByTask.get(t.id) ?? [];
                  const hasVid = mats.some((m) => catOf(m.kind) === "video");
                  const hasDoc = mats.some((m) => catOf(m.kind) === "doc");
                  return (
                    <div key={t.id} className="gl-row" onClick={() => setOpenId(t.id)}>
                      <span className="gl-dot" style={{ background: STATUS_COLOR[st], borderColor: STATUS_COLOR[st] }}>{st === "done" ? IconChkS : null}</span>
                      <span className="gl-tn">{hasVid ? "🎥 " : hasDoc ? "📄 " : ""}{t.title}</span>
                      <span className="gl-badge" style={{ color: STATUS_COLOR[st] }}>{STATUS_LABEL[st]}</span>
                      {dstr && <span className="gl-when">{st === "late" ? `${dstr} · atrasado` : dstr}</span>}
                      <span className="gl-go">›</span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {view === "cronograma" && (<>
      <div className="glegend">
        <span><i style={{ background: "#10B981" }} /> Concluído</span>
        <span><i style={{ background: "#6E86FF" }} /> Em execução</span>
        <span><i style={{ background: "#F5B564" }} /> Aguardando você</span>
        <span><i style={{ background: "#F87171" }} /> Atrasado</span>
        <span><i style={{ background: "#4B5563" }} /> A fazer</span>
      </div>

      <div className="gwrap">
        <div className="ginner">
          {hasDates && (
            <div className="gtoday" style={{ left: `calc(280px + (100% - 280px) * ${frac(now)})` }}><span>HOJE</span></div>
          )}
          <div className="ghead">
            <div className="gcolh">Etapa / tarefa</div>
            <div className="gtime">
              {months.map((m, i) => (
                <div key={i} className="gmonth" style={{ left: `${m.leftPct}%`, width: `${m.widthPct}%` }}>{m.label}</div>
              ))}
            </div>
          </div>

          {allGroups.map((g, gi) => {
            const ts = g.tasks;
            const total = ts.length;
            const done = ts.filter((t) => t.done).length;
            const overdue = ts.filter((t) => !t.done && t.dueDate && new Date(t.dueDate).getTime() < now).length;
            const tag = total === 0 ? "a iniciar" : done === total ? "concluída" : overdue > 0 ? `${overdue} em atraso` : `${done}/${total}`;
            const color = GROUP_COLORS[gi % GROUP_COLORS.length];
            return (
              <div key={g.key}>
                <div className="ggrp">
                  <span className="pb" style={{ background: color }}>{String(gi + 1).padStart(2, "0")}</span>
                  <span className="gt">{g.label}</span>
                  <span className="tagm">{tag}</span>
                </div>
                {total === 0 && (
                  <div className="grow" style={{ cursor: "default" }}>
                    <div className="gnm"><div className="td" style={{ fontStyle: "italic" }}>nenhuma tarefa ainda</div></div>
                    <div className="gtk" />
                  </div>
                )}
                {ts.map((t) => {
                  const mats = matsByTask.get(t.id) ?? [];
                  const hasVid = mats.some((m) => catOf(m.kind) === "video");
                  const hasDoc = mats.some((m) => catOf(m.kind) === "doc");
                  const sp = spanOf(t);
                  const dstr = sp
                    ? (t.startDate && t.dueDate ? `${fmtDM(new Date(t.startDate))}–${fmtDM(new Date(t.dueDate))}` : fmtDM(new Date((t.dueDate ?? t.startDate)!)))
                    : "sem data";
                  return (
                    <div key={t.id} className="grow" onClick={() => setOpenId(t.id)}>
                      <div className="gnm">
                        <div className="tn" title={t.title}>{hasVid ? "🎥 " : hasDoc ? "📄 " : ""}{t.title}</div>
                        <div className="td">{statusOf(t, now) === "late" ? `${dstr} · atrasado` : statusOf(t, now) === "wait" ? "aguardando você" : dstr}</div>
                      </div>
                      <div className="gtk"><Bar t={t} /></div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      </>)}

      {taskMats.length > 0 && (
        <div className="gattach">
          <div className="gattach-h">Anexos das entregas 📎</div>
          <div className="arail">
            {taskMats.map(({ m, taskTitle }) => <MatPoster key={m.id} m={m} taskTitle={taskTitle} />)}
          </div>
        </div>
      )}

      {openTask && (() => {
        const st = statusOf(openTask, now);
        const grp = taskGroup.get(openTask.id);
        const gi = grp?.idx ?? 0;
        const color = GROUP_COLORS[gi % GROUP_COLORS.length];
        const label = grp?.label || openTask.stage?.trim() || "Atividade";
        const mats = matsByTask.get(openTask.id) ?? [];
        return (
          <div className="gov" onClick={() => setOpenId(null)}>
            <div className="gmodal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <button className="gx" aria-label="Fechar" onClick={() => setOpenId(null)}>{IconX}</button>
              <div className="gmh">
                <div className="gmchips">
                  <span className="gmph" style={{ background: color }}>{String((gi < 0 ? 0 : gi) + 1).padStart(2, "0")} · {label}</span>
                  <span className={`gmpill ${st}`}>{STATUS_LABEL[st]}</span>
                </div>
                <h3 className="gmt">{openTask.title}</h3>
              </div>
              <div className="gmdt">
                <div><div className="k">Início</div><div className="v">{openTask.startDate ? fmtDM(new Date(openTask.startDate)) : "—"}</div></div>
                <div><div className="k">Fim</div><div className="v">{openTask.dueDate ? fmtDM(new Date(openTask.dueDate)) : "—"}</div></div>
              </div>
              {openTask.description && (
                <div className="gms"><h4>Descrição</h4><DescricaoView text={openTask.description} mediaUrl={descMediaUrl} className="desc" /></div>
              )}
              {openTask.checklist.length > 0 && (
                <div className="gms">
                  <h4>Checklist</h4>
                  <ul className="tkck">
                    {openTask.checklist.map((c, i) => (
                      <li key={i} className={c.done ? "on" : ""}>
                        <span className="ck">{c.done ? IconChkS : ""}</span>
                        <span className="ckt">{c.text}</span>
                        {c.done && c.doneAt && <span className="ckd">{new Date(c.doneAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {openTask.comments.length > 0 && (
                <div className="gms">
                  <h4>O que estamos fazendo</h4>
                  <ul className="tkupd">
                    {openTask.comments.map((c, i) => (
                      <li key={i} className={c.by === "client" ? "byclient" : ""}>
                        <span className="fdot" />
                        <div className="fbubble">
                          <div className="fhead">
                            <b className="fauthor">{c.by === "client" ? "Você" : "Equipe Azz"}</b>
                            <span className="fdate">{fmtDataHora(c.at)}</span>
                          </div>
                          {c.text && <RichMessageBody text={c.text} className="ftext" linkMode="short" linkClassName="underline break-all" />}
                          {!!c.attachments?.length && (
                            <div className="cfiles">
                              {c.attachments.map((a) => <ClientFileCard key={a.id} a={a} url={fileUrl(a.id)} dl={fileUrl(a.id, true)} />)}
                            </div>
                          )}
                          {!!c.links?.length && (
                            <div className="clinks">
                              {c.links.map((l, li) => (
                                <a key={li} href={l.url} target="_blank" rel="noopener noreferrer" title={l.url}>🔗 {l.title || l.url}</a>
                              ))}
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {!!openTask.files?.length && (
                <div className="gms">
                  <h4>Arquivos</h4>
                  <div className="cfiles">
                    {openTask.files.map((f) => <ClientFileCard key={f.id} a={f} url={fileUrl(f.id)} dl={fileUrl(f.id, true)} />)}
                  </div>
                </div>
              )}
              {mats.length > 0 && (
                <div className="gms"><h4>Anexos</h4><div className="tkmats">{mats.map((m) => <MatRow key={m.id} m={m} />)}</div></div>
              )}
              {openTask.awaitingClient && (
                <div className="gms"><h4>Aguardando você</h4><TaskRespond taskId={openTask.id} /></div>
              )}
              <div className="gmfoot">
                {openTask.updatedAt && <div className="tkupat">Atualizado em {new Date(openTask.updatedAt).toLocaleDateString("pt-BR")}</div>}
              </div>
            </div>
          </div>
        );
      })()}
    </>
  );
}
