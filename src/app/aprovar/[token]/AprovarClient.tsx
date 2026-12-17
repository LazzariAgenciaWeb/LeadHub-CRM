"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { MarkdownDoc } from "@/components/MarkdownDoc";
import { RichMessageBody } from "@/components/RichMessageBody";
import ClientePendencias, { PortalAcesso, type ItemPendente } from "@/components/ClientePendencias";
import type { AdjustmentView } from "@/lib/approval-adjustments";
import { SHELL_CSS, BrandBar, brandVars } from "@/components/ClientePublicShell";

/**
 * Tela do CLIENTE pra aprovar uma peça pelo link do WhatsApp (sem login).
 * Pensada pro celular: carrossel com swipe, botões fixos no rodapé, nome
 * lembrado no aparelho pra não digitar toda vez.
 *
 * Ajuste é uma LISTA: cada pessoa anota quantos quiser (em um arquivo ou na
 * peça toda), todo mundo vê o que já foi pedido, e só "Enviar ajustes pra
 * equipe" fecha a rodada. Depois do envio, "Esqueci uma coisa" ainda entra.
 */

export type ApprovalFile = {
  id: string; fileName: string; mimeType: string; status: string | null; note: string | null;
  /** Conteúdo de .md/.txt (matéria de blog), lido no servidor pra ler no link. */
  text?: string;
  textKind?: "md" | "txt";
  /** Vídeo enviado: endereço final e fixo do arquivo (sem redirect a cada trecho). */
  src?: string;
  /** Vídeo/arquivo por link (Drive, YouTube): URL do player e o link original. */
  embed?: string;
  href?: string;
  /** Vídeo do Drive tocado pelo GoHub (conta de serviço); falhou → volta pro `embed`. */
  stream?: string;
  /** Tipo do arquivo no Drive (video/… ou image/…). */
  streamType?: string;
  /** Versão anterior que esta substitui (voltou com ajuste) — mostra Antes/Agora. */
  prev?: { id: string; fileName: string; mimeType: string; note: string | null };
};

/** Texto em destaque (📌): item da peça que o cliente aprova ou pede ajuste. */
export type ApprovalText = { id: string; text: string; at: string; status: string | null; note: string | null; label: string | null };

type Props = {
  token: string;
  title: string;
  description: string | null;
  clientName: string | null;
  projectName: string;
  panelToken: string | null;
  status: string;
  round: number;
  sentAt: string | null;
  dueDate: string | null;
  /** Prazo antes de mudar por ajuste — mostra "05/12 → 11/12". */
  originalDueDate?: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  versionText: string;
  files: ApprovalFile[];
  /** Versões anteriores que voltaram pra ajuste, com o pedido (rodada 2+). */
  previous: ApprovalFile[];
  links: { url: string; title: string }[];
  brand: { name: string; logoUrl: string | null; color: string | null };
  history: {
    text: string; who: string | null; kind: "sent" | "approve" | "adjust" | "note" | "team" | "due" | "done" | "pick"; at: string; round: number | null;
    files: { id: string; fileName: string; mimeType: string }[];
  }[];
  highlights: ApprovalText[];
  /** Outras peças/chamados esperando o cliente + porta do portal. */
  pendencias: {
    aprovacoes: ItemPendente[];
    chamados:   ItemPendente[];
    temAcesso:  boolean;
    agencia:    { name: string; phone: string | null };
  };
  /** URL dos prints do descritivo, com `__ID__` no lugar do id do material. */
  mediaBase: string;
  /** Ajustes desta rodada (anotados e já enviados). */
  adjustments: AdjustmentView[];
  /** Ajustes enviados na versão anterior — o cliente confere o que foi feito. */
  previousAdjustments: AdjustmentView[];
  /** Artes aprovadas em versões anteriores (não voltam no carrossel). */
  approvedBefore: { id: string; fileName: string; mimeType: string }[];
  /** Itens que o cliente já aprovou um a um nesta rodada. */
  picks: { id: string; by: string; at: string }[];
};

const NAME_KEY = "lh-aprovador-nome";
// Aparelho que anotou (sem login): só ele corrige ou tira o próprio ajuste.
const DEVICE_KEY = "lh-aprovador-aparelho";
const MINE_KEY = "lh-ajustes-meus";

const STYLE = `
.lay{display:grid;grid-template-columns:minmax(0,1fr);gap:4px}
.cmed,.cinfo{min-width:0}
@media (min-width:980px){
  .apw{padding:28px 32px 150px}
  .lay{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:32px;align-items:start}
  .cmed{position:sticky;top:16px}
  .slide{height:min(76vh,780px)}
  .cmed .car{margin-left:0;margin-right:0;padding:0}
  .cinfo .card:first-child{margin-top:18px}
}
@media (min-width:640px) and (max-width:979px){.apw{max-width:760px;padding:24px 24px 170px}}
.car{margin:18px -16px 0;display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:10px;padding:0 16px;scrollbar-width:none}
.car::-webkit-scrollbar{display:none}
.slide{flex:0 0 100%;scroll-snap-align:center;border-radius:18px;overflow:hidden;background:#000;border:1px solid var(--line);position:relative;
  height:min(60vh,620px);display:flex;align-items:center;justify-content:center}
.slide img,.slide video{display:block;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain}
.slide .doc{background:#0B0D15;width:100%;height:100%;justify-content:center;padding:28px 18px;display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.slide .tags{position:absolute;top:10px;left:10px;display:flex;gap:6px;z-index:2}
.slide .tag{font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;background:rgba(6,7,12,.75);border:1px solid var(--line2)}
.slide .tag.story{color:#F7C5FF;border-color:rgba(214,120,255,.45)}
.slide .tag.feed{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 45%,transparent)}
.slide .wm{position:absolute;left:0;right:0;bottom:0;padding:22px 12px 10px;z-index:2;pointer-events:none;
  background:linear-gradient(180deg,transparent,rgba(0,0,0,.72));color:rgba(255,255,255,.88);font-size:12px;font-weight:600;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 2px rgba(0,0,0,.6)}
.carw{position:relative}
.dl{position:absolute;top:10px;right:10px;z-index:2;display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;
  background:rgba(6,7,12,.75);border:1px solid var(--line2);color:var(--ink);text-decoration:none}
.dlall{display:flex;justify-content:center;margin-top:8px}
.dlall button{background:none;border:0;color:var(--accent);font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;padding:4px 8px}
.arr{position:absolute;top:50%;transform:translateY(-50%);z-index:3;width:40px;height:40px;border-radius:999px;border:1px solid var(--line2);
  background:rgba(6,7,12,.72);color:var(--ink);font-size:20px;line-height:1;display:grid;place-items:center;cursor:pointer;backdrop-filter:blur(6px)}
.arr:disabled{opacity:.25;cursor:default}
.arr.l{left:6px}.arr.r{right:6px}
.dots{display:flex;justify-content:center;gap:6px;margin-top:10px}
.dot{width:8px;height:8px;border-radius:999px;background:var(--line2);border:0;padding:0;flex:none;cursor:pointer;transition:width .2s}
.dot.on{background:var(--accent);width:22px}
.count{text-align:center;color:var(--ink3);font-size:12px;margin-top:6px}
.card.texto{padding:20px 20px 22px;border-color:var(--line2)}
.card.prev{border-color:rgba(251,146,60,.3);background:rgba(251,146,60,.05)}
.prevrow{display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-top:1px solid var(--line)}
.prevrow:first-of-type{border-top:0;padding-top:4px}
.prevrow .th{position:relative;flex:none;width:64px;height:64px;border-radius:10px;overflow:hidden;border:1px solid var(--line2);background:#0B0D15;display:grid;place-items:center;font-size:22px}
.prevrow .th img{width:100%;height:100%;object-fit:cover;opacity:.55;filter:grayscale(.6)}
.prevrow .th b{position:absolute;left:0;right:0;bottom:0;text-align:center;font-size:9px;font-weight:800;letter-spacing:.04em;color:#fff;background:#EA580C;padding:2px 0}
.prevrow .th b.rep{background:#DC2626}
.prevrow .pd{min-width:0;flex:1}
.prevrow .pd small{display:block;font-size:11px;color:var(--ink3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.prevrow .pd div{font-size:14px;color:var(--ink);white-space:pre-wrap;word-break:break-word;margin-top:2px}
.card.texto .pre{font-size:15.5px;line-height:1.65;color:var(--ink)}
.acc{color:var(--accent);text-decoration:underline;text-decoration-color:color-mix(in srgb, var(--accent) 45%, transparent);word-break:break-all}
.hist{display:flex;flex-direction:column;gap:8px}
.msg{padding:9px 12px;border-radius:12px;font-size:13px;white-space:pre-wrap;word-break:break-word;max-width:92%}
.msg.me{align-self:flex-end;background:rgba(110,134,255,.14);border:1px solid rgba(110,134,255,.3)}
.msg.adjust{align-self:stretch;max-width:100%;background:rgba(245,181,100,.10);border:1px solid rgba(245,181,100,.45)}
.msg.approve{align-self:stretch;max-width:100%;background:rgba(79,209,160,.10);border:1px solid rgba(79,209,160,.45)}
.msg.note{align-self:stretch;max-width:100%;background:rgba(110,134,255,.10);border:1px solid rgba(110,134,255,.3)}
.msg.team{align-self:stretch;max-width:100%;background:var(--card);border:1px solid var(--line)}
.msg.team .mh{color:var(--ink2)}
.msg.sent{align-self:stretch;max-width:100%;background:color-mix(in srgb,var(--accent) 8%,transparent);border:1px dashed color-mix(in srgb,var(--accent) 45%,transparent)}
.msg.sent .mh{color:var(--accent)}
.thumbs{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.thumbs a{display:block;width:64px;height:64px;border-radius:8px;overflow:hidden;border:1px solid var(--line2);background:#000;position:relative}
.thumbs img{width:100%;height:100%;object-fit:cover;display:block}
.thumbs span{position:absolute;inset:0;display:grid;place-items:center;font-size:10px;color:var(--ink2);text-transform:uppercase}
.hlbox{border-color:color-mix(in srgb,var(--accent) 50%,transparent);background:color-mix(in srgb,var(--accent) 7%,transparent)}
.hlbox h3{color:var(--accent)}
.hlbox .hlitem+.hlitem,.texto .hlitem+.hlitem{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}
.hlitem .hlh{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px;font-size:12px}
.hlitem .hlh b{color:var(--ink2,var(--ink))}
.hlitem .hs{font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;border:1px solid var(--line2)}
.hlitem .hs.ok{color:#34D399;border-color:rgba(52,211,153,.45)}
.hlitem .hs.alt{color:var(--warn);border-color:rgba(245,181,100,.5)}
.hlitem.ok .pre{opacity:.7}
.hlitem .hln{font-size:13px;color:var(--warn);margin-bottom:6px}
.hlitem .hlbtn{margin-top:8px;font-size:12px;font-weight:700;color:var(--warn);background:transparent;border:1px solid rgba(245,181,100,.45);border-radius:999px;padding:5px 12px;cursor:pointer}
.slide .tag.nv{color:#34D399;border-color:rgba(52,211,153,.45)}
.slide .vt{position:absolute;top:44px;right:10px;z-index:3;display:flex;background:rgba(6,7,12,.8);border:1px solid var(--line2);border-radius:999px;padding:2px}
.slide .vt button{font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;border:0;background:transparent;color:var(--ink3);cursor:pointer}
.slide .vt button.on{background:#2A3150;color:#fff}
.vnote{font-size:13px;margin-top:10px}
.vnote.alt{border-color:rgba(245,181,100,.45);background:rgba(245,181,100,.08)}
.vnote.alt b{color:var(--warn)}
.tabs{display:flex;gap:4px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:3px;margin:14px 0 6px}
.tabs button{flex:1;border:0;background:transparent;color:var(--ink3);font-size:13px;font-weight:700;padding:8px 0;border-radius:9px;cursor:pointer}
.tabs button.on{background:#1B2134;color:var(--ink)}
.mudoulink{display:block;width:100%;text-align:left;margin:6px 0 4px;font-size:13px;font-weight:600;color:var(--accent);background:transparent;border:0;padding:4px 0;cursor:pointer}
.tabbody{max-width:720px}
.tabbody .card{margin-top:12px}
.card.prazo{border-color:rgba(167,139,250,.45);background:rgba(167,139,250,.06)}
.card.prazo s{color:var(--ink3)}
.vsrow{display:flex;gap:12px;align-items:center;padding:10px 0;border-top:1px solid var(--line)}
.vsrow:first-of-type{border-top:0}
.vsth{display:flex;align-items:center;gap:6px;background:transparent;border:0;padding:0;cursor:pointer;flex:none}
.vsth img{width:56px;height:70px;object-fit:cover;border-radius:8px;border:1px solid var(--line2)}
.vsth img.old{opacity:.55;filter:grayscale(.5)}
.vsth .arrow{color:var(--ink3)}
.vsrow .pd{min-width:0;flex:1}
.vsrow .pd small{display:block;font-size:11px;color:var(--ink3)}
.vsrow .pd div{font-size:14px;color:var(--ink)}
.iact{display:flex;gap:8px;justify-content:center;align-items:center;margin-top:10px;flex-wrap:wrap}
.ibtn{font-size:13px;font-weight:700;border-radius:999px;padding:8px 14px;cursor:pointer;border:1px solid var(--line2);background:transparent;color:var(--ink)}
.ibtn.ok{background:#10B981;border-color:#10B981;color:#04140D}
.ibtn.adj{color:var(--warn);border-color:rgba(245,181,100,.5)}
.iok{font-size:13px;font-weight:700;color:#34D399}
.ialt{font-size:13px;font-weight:700;color:var(--warn)}
.prog{display:flex;gap:6px;justify-content:center;flex-wrap:wrap;font-size:12.5px;color:var(--ink3)}
.prog b{color:var(--ink)}
.who{display:flex;gap:6px;justify-content:center;align-items:center;font-size:12.5px;color:var(--ink3)}
.who b{color:var(--ink)}
.sub{font-size:12.5px;color:var(--ink3);text-align:center;line-height:1.45}
.ilink{font-size:12px;color:var(--ink3);background:transparent;border:0;text-decoration:underline;cursor:pointer}
.dot.d-ok{background:#34D399}
.dot.d-adj{background:var(--warn)}
.tl{list-style:none;margin:6px 0 0;padding:0;position:relative}
.tl:before{content:"";position:absolute;left:8px;top:6px;bottom:6px;width:2px;background:var(--line2)}
.tli{position:relative;padding:0 0 16px 30px}
.tli .c{position:absolute;left:1px;top:2px;width:16px;height:16px;border-radius:50%;border:2px solid;box-shadow:0 0 0 3px var(--card)}
.tli .w{font-size:11px;color:var(--ink3)}
.tli .t{font-weight:700;font-size:14px;color:var(--ink)}
.tli .d{font-size:13px;color:var(--ink);white-space:pre-wrap;word-break:break-word;margin-top:2px}
.tli small{display:block;font-size:11px;color:var(--ink3);margin-top:2px}
.tli .thumbs{margin-top:6px}
.leg{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:11px;color:var(--ink3);border-top:1px solid var(--line);padding-top:10px;margin-top:4px}
.leg span{display:inline-flex;align-items:center;gap:5px}
.leg i{width:8px;height:8px;border-radius:50%;display:inline-block}
.msg .mh{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;font-size:12px;font-weight:700}
.msg.adjust .mh{color:var(--warn)}
.msg.approve .mh{color:var(--ok)}
.msg .ver{font-size:10px;font-weight:700;padding:1px 7px;border-radius:999px;border:1px solid var(--line2);color:var(--ink2)}
.msg.them{align-self:flex-start;background:var(--card);border:1px solid var(--line)}
.msg small{display:block;color:var(--ink3);font-size:11px;margin-top:2px}
.bar{position:fixed;left:0;right:0;bottom:0;background:linear-gradient(180deg,rgba(6,7,12,0),rgba(6,7,12,.92) 22%,#06070C);padding:22px 16px calc(14px + env(safe-area-inset-bottom))}
.barw{max-width:760px;margin:0 auto;display:flex;flex-direction:column;gap:8px}
.row{display:flex;gap:8px}
.lk{display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:12px;border:1px solid var(--line2);background:#0B0D15;color:var(--ink);text-decoration:none;font-size:14px;font-weight:600;margin-top:8px}
.lk:first-of-type{margin-top:0}
.lk span.t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lk span.go{color:var(--accent);font-size:13px}
.links{margin-top:22px;display:flex;flex-direction:column;gap:8px;font-size:13px}
.links a{color:var(--ink2)}
a.open{color:var(--accent);font-size:13px;font-weight:600}
.slide.read{background:#F6F5F1;align-items:stretch;justify-content:stretch}
.paper{width:100%;height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:44px 22px 70px;color:#1C1C1E;
  font-size:16px;line-height:1.7;text-align:left}
.paper.txt{white-space:pre-wrap;word-break:break-word}
.paper h1,.paper h2,.paper h3,.paper h4{line-height:1.3;margin:1.2em 0 .45em;color:#0E0E10;letter-spacing:-.01em}
.paper h1{font-size:26px;margin-top:.2em}.paper h2{font-size:21px}.paper h3{font-size:18px}.paper h4{font-size:16px}
.paper p{margin:0 0 1em}.paper ul,.paper ol{margin:0 0 1em;padding-left:1.4em}.paper li{margin:.25em 0}
.paper a{color:#2952CC;text-decoration:underline}
.paper blockquote{margin:0 0 1em;padding:.4em 1em;border-left:3px solid #C9C6BC;color:#45454A;background:rgba(0,0,0,.03)}
.paper code{font-family:ui-monospace,Menlo,monospace;font-size:.88em;background:rgba(0,0,0,.06);padding:.1em .35em;border-radius:4px}
.paper pre{background:#ECEAE3;padding:12px 14px;border-radius:8px;overflow-x:auto;margin:0 0 1em}.paper pre code{background:none;padding:0}
.paper hr{border:0;border-top:1px solid #D8D5CC;margin:1.6em 0}
.paper img{max-width:100%;height:auto;border-radius:8px;margin:.4em 0}
.paper .in{max-width:720px;margin:0 auto}
.slide .full{position:absolute;right:10px;bottom:10px;z-index:3;font-size:12px;font-weight:700;padding:7px 12px;border-radius:999px;
  background:#1C1C1E;color:#fff;border:0;cursor:pointer}
.reader{position:fixed;inset:0;z-index:60;background:#F6F5F1;display:flex;flex-direction:column}
.reader .rbar{display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid #DEDBD2;background:#EFEDE7;color:#1C1C1E}
.reader .rbar b{flex:1;min-width:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.reader .rbar button{font-size:13px;font-weight:700;padding:7px 14px;border-radius:999px;border:0;background:#1C1C1E;color:#fff;cursor:pointer}
.reader .paper{flex:1;height:auto;padding-bottom:40px}
.slide .emb{display:block;width:100%;height:100%;border:0;background:#000}
.slide .tag.adjn{color:var(--warn);border-color:rgba(245,181,100,.5)}
.card.adjc{border-color:rgba(245,181,100,.35)}
.card.adjc h3{color:var(--warn)}
.adjl{display:flex;flex-direction:column;gap:8px}
.adj{padding:10px 12px;border-radius:12px;background:rgba(245,181,100,.07);border:1px solid rgba(245,181,100,.3);font-size:14px;white-space:pre-wrap;word-break:break-word}
.adj.sent{background:var(--card);border-color:var(--line)}
.adj.done{background:rgba(79,209,160,.07);border-color:rgba(79,209,160,.35)}
.adj .ah{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:11px;color:var(--ink3);margin-bottom:3px;white-space:normal}
.adj .ah b{color:var(--ink2);font-weight:700}
.adj .fl{padding:1px 7px;border-radius:999px;border:1px solid var(--line2);color:var(--ink2);font-weight:700;background:none;font-family:inherit;font-size:11px;cursor:pointer}
.adj .st{margin-left:auto;font-weight:700}
.adj.done .st{color:var(--ok)}
.adj .acts{display:flex;gap:14px;margin-top:6px}
.adj .acts button{background:none;border:0;padding:0;color:var(--ink3);font-size:12px;cursor:pointer;font-family:inherit;text-decoration:underline}
.tgt{display:flex;gap:6px;flex-wrap:wrap}
.tgt button{border:1px solid var(--line2);background:transparent;color:var(--ink2);border-radius:999px;padding:6px 12px;font-size:13px;cursor:pointer;font-family:inherit}
.tgt button.on{border-color:var(--warn);color:var(--warn);background:rgba(245,181,100,.1)}
.confirm{padding:12px;border-radius:12px;background:rgba(245,181,100,.08);border:1px solid rgba(245,181,100,.4);font-size:14px}
.btn.warn{background:var(--warn);color:#1A1205}
`;

// Descritivo como o cliente vê: texto puro + prints colados ([[img:id]]),
// com títulos, listas e negrito (## / - / 1. / **) e os endereços clicáveis.
// Nada de HTML vindo do banco — a página é pública.
function TextoPeca({ text, mediaBase }: { text: string; mediaBase: string }) {
  const clean = text.replace(/<[^>]+>/g, "");
  const parts = clean.split(/\[\[img:([a-zA-Z0-9_-]+)\]\]/);
  return (
    <div className="pre">
      {parts.map((part, i) =>
        i % 2 === 1
          // eslint-disable-next-line @next/next/no-img-element
          ? <img key={i} src={mediaBase.replace("__ID__", part)} alt="" loading="lazy" />
          : part ? <RichMessageBody key={i} text={part} linkMode="short" linkClassName="acc" /> : null,
      )}
    </div>
  );
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
const newKey = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
// Marcadores do histórico do cliente — mesmas cores da linha do tempo da equipe.
const HIST: Record<Props["history"][number]["kind"], { title: string; color: string; hollow?: boolean }> = {
  sent:    { title: "Enviada pra sua aprovação", color: "#fbbf24" },
  approve: { title: "Você aprovou",              color: "#34d399" },
  pick:    { title: "Você aprovou um item",      color: "#34d399", hollow: true },
  adjust:  { title: "Você pediu ajuste",         color: "#fb7185" },
  done:    { title: "Ajuste feito pela equipe",  color: "#34d399", hollow: true },
  due:     { title: "Previsão de entrega mudou", color: "#a78bfa" },
  team:    { title: "Equipe",                    color: "#60a5fa" },
  note:    { title: "Você comentou",             color: "#94a3b8" },
};
const LEGEND: [string, string][] = [
  ["#fbbf24", "Com você"], ["#fb7185", "Ajuste pedido"], ["#34d399", "Aprovado / feito"], ["#60a5fa", "Equipe"], ["#a78bfa", "Prazo"],
];

const ajustes = (n: number) => `${n} ajuste${n === 1 ? "" : "s"}`;

export default function AprovarClient(p: Props) {
  const [status, setStatus] = useState(p.status);
  // idle · note (anotando um ajuste, ou corrigindo `editing`) · confirm (aprovar com ajuste anotado)
  const [mode, setMode] = useState<"idle" | "note" | "confirm">("idle");
  const [name, setName] = useState("");
  // Nome já guardado no aparelho: mostra "Você: X · trocar" em vez do campo.
  const [nameSet, setNameSet] = useState(false);
  const [text, setText] = useState("");
  const [target, setTarget] = useState<"file" | "all">("file");
  const [editing, setEditing] = useState<string | null>(null);
  // Ajuste num texto 📌 (id "txt:…") em vez do arquivo do carrossel.
  const [noteFor, setNoteFor] = useState<string | null>(null);
  // Arte com versão nova mostrando a ANTERIOR (id do arquivo atual).
  const [before, setBefore] = useState<Record<string, boolean>>({});
  // Vídeo do Drive pelo GoHub que não tocou: cai no player do Google.
  const [streamFail, setStreamFail] = useState<Record<string, boolean>>({});
  // Abas: a peça (carrossel), o que mudou desde a versão anterior e o histórico.
  const [tab, setTab] = useState<"pecas" | "mudou" | "hist">("pecas");
  const [picks, setPicks] = useState(p.picks);
  const picked = new Set(picks.map((x) => x.id));
  // Itens que dá pra aprovar um a um: arquivos/vídeos + textos ainda pendentes.
  const itemCount = p.files.length + p.highlights.filter((h) => h.label).length;
  const [adjs, setAdjs] = useState<AdjustmentView[]>(p.adjustments);
  const [mine, setMine] = useState<string[]>([]);
  const deviceKey = useRef("");
  const [confirmInfo, setConfirmInfo] = useState<{ count: number; authors: string } | null>(null);
  const [sentCount, setSentCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [done, setDone] = useState<null | "approve" | "adjust">(null);
  const [idx, setIdx] = useState(0);
  // Formato detectado pela proporção da imagem: vertical 9:16 = Stories, o resto = Feed.
  const [fmtOf, setFmtOf] = useState<Record<string, "story" | "feed">>({});
  // Matéria de blog aberta em tela cheia (id do arquivo).
  const [readId, setReadId] = useState<string | null>(null);
  const reading = readId ? p.files.find((x) => x.id === readId) ?? null : null;
  const carRef = useRef<HTMLDivElement>(null);

  const pending = status === "AGUARDANDO_CLIENTE" && !done;
  // Ajustes já foram pra equipe e a versão nova ainda não saiu: "Esqueci uma coisa".
  const afterSend = !pending && status !== "APROVADO" && status !== "AGUARDANDO_CLIENTE" && p.round > 0;
  const open = adjs.filter((a) => !a.sentAt);
  // Itens ainda sem decisão (nem aprovados, nem com ajuste anotado).
  const itemIds = [...p.files.map((f) => f.id), ...p.highlights.filter((h) => h.label).map((h) => h.id)];
  const comAjuste = new Set(open.map((a) => a.fileId).filter((x): x is string => !!x));
  const semDecisao = itemIds.filter((id) => !picked.has(id) && !comAjuste.has(id)).length;
  const aprovadosN = itemIds.filter((id) => picked.has(id)).length;
  const ajustadosN = itemIds.filter((id) => comAjuste.has(id)).length;
  const countFor = (fid: string) => adjs.filter((a) => a.fileId === fid).length;
  const fileUrl = (id: string) => `/api/aprovar/${p.token}/arquivo/${id}`;

  useEffect(() => {
    // Nome lembrado no aparelho: só existe no navegador, então entra depois da
    // hidratação (ler no useState quebraria o HTML do servidor).
    try {
      const saved = localStorage.getItem(NAME_KEY) ?? "";
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setName(saved);
      setNameSet(saved.trim().length >= 2);
      let k = localStorage.getItem(DEVICE_KEY);
      if (!k) { k = newKey(); localStorage.setItem(DEVICE_KEY, k); }
      deviceKey.current = k;
      setMine(JSON.parse(localStorage.getItem(MINE_KEY) ?? "[]"));
    } catch { deviceKey.current ||= newKey(); }
    // "Visto" só pelo navegador — o robô de prévia do WhatsApp não roda JS.
    if (p.status === "AGUARDANDO_CLIENTE") {
      fetch(`/api/aprovar/${p.token}/visto`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ open: true, seen: p.files.length ? 1 : 0, total: p.files.length }),
      }).catch(() => {});
    }
  }, [p.status, p.token, p.files.length]);

  // Imagem que já carregou antes da hidratação não dispara onLoad: mede aqui.
  useEffect(() => {
    const imgs = carRef.current?.querySelectorAll("img") ?? [];
    const found: Record<string, "story" | "feed"> = {};
    imgs.forEach((im, i) => {
      const f = p.files.filter((x) => x.mimeType.startsWith("image/"))[i];
      if (f && im.complete && im.naturalWidth) found[f.id] = im.naturalHeight / im.naturalWidth >= 1.6 ? "story" : "feed";
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (Object.keys(found).length) setFmtOf((m) => ({ ...found, ...m }));
  }, [p.files]);

  // Baixa um por um (sem zip): o navegador pode pedir permissão pra vários downloads.
  const [downloading, setDownloading] = useState(false);
  async function downloadAll() {
    setDownloading(true);
    for (const f of p.files.filter((x) => !x.embed)) {
      const a = document.createElement("a");
      a.href = `${fileUrl(f.id)}?download=1`;
      a.download = f.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await new Promise((r) => setTimeout(r, 700));
    }
    setDownloading(false);
  }

  // Até onde o cliente passou no carrossel (a equipe vê "viu 5 de 7"). Manda
  // só quando passa do máximo já visto — no máximo um aviso por slide.
  const maxSeen = useRef(1);
  useEffect(() => {
    if (p.status !== "AGUARDANDO_CLIENTE" || idx + 1 <= maxSeen.current) return;
    maxSeen.current = idx + 1;
    fetch(`/api/aprovar/${p.token}/visto`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seen: maxSeen.current, total: p.files.length }),
      keepalive: true,
    }).catch(() => {});
  }, [idx, p.status, p.token, p.files.length]);

  // Índice pelo slide mais perto do centro (com gap/padding, scrollLeft/largura erra).
  function onScroll() {
    const el = carRef.current;
    if (!el) return;
    const mid = el.scrollLeft + el.clientWidth / 2;
    let best = 0, bestD = Infinity;
    Array.from(el.children).forEach((c, i) => {
      const s = c as HTMLElement;
      const d = Math.abs(s.offsetLeft - el.offsetLeft + s.offsetWidth / 2 - mid);
      if (d < bestD) { bestD = d; best = i; }
    });
    setIdx(best);
  }
  function goTo(i: number) {
    const el = carRef.current;
    const slide = el?.children[i] as HTMLElement | undefined;
    if (!el || !slide) return;
    setIdx(i);
    el.scrollTo({ left: slide.offsetLeft - el.offsetLeft - (el.clientWidth - slide.offsetWidth) / 2, behavior: "smooth" });
  }
  // Setas do teclado no computador.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (e.key === "ArrowRight") goTo(Math.min(idx + 1, p.files.length - 1));
      if (e.key === "ArrowLeft") goTo(Math.max(idx - 1, 0));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });



  function hasName(): boolean {
    if (name.trim().length >= 2) return true;
    setNameSet(false);
    setErr("Escreva seu nome pra registrar quem pediu.");
    return false;
  }
  function rememberName() {
    try { localStorage.setItem(NAME_KEY, name.trim()); } catch { /* sem storage */ }
    setNameSet(true);
  }

  // Abre a caixa pra anotar um ajuste novo (ou corrigir um já anotado).
  function startNote(id?: string, textId?: string) {
    const a = id ? adjs.find((x) => x.id === id) : null;
    setErr(null); setOkMsg(null);
    setNoteFor(textId ?? null);
    setEditing(a?.id ?? null);
    setText(a?.text ?? "");
    setTarget(p.files.length > 1 ? "file" : "all");
    setMode("note");
  }

  async function saveNote() {
    setErr(null);
    if (!hasName()) return;
    if (!text.trim()) { setErr("Escreva o que precisa mudar."); return; }
    setBusy(true);
    rememberName();
    const res = await fetch(editing ? `/api/aprovar/${p.token}/ajustes/${editing}` : `/api/aprovar/${p.token}/ajustes`, {
      method: editing ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.trim(), text: text.trim(), deviceKey: deviceKey.current,
        fileId: noteFor ?? (target === "file" ? p.files[idx]?.id ?? null : null),
      }),
    }).catch(() => null);
    setBusy(false);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) { setErr(data?.error ?? "Não deu certo. Tente de novo."); return; }
    const a: AdjustmentView = data.adjustment;
    setAdjs((list) => (editing ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a]));
    if (!editing) {
      const next = [...mine, a.id].slice(-200);
      setMine(next);
      try { localStorage.setItem(MINE_KEY, JSON.stringify(next)); } catch { /* sem storage */ }
    }
    setText(""); setEditing(null); setNoteFor(null); setMode("idle");
    setOkMsg(a.late ? "Recebido! Foi pra equipe junto com os outros ajustes." : "Anotado. Pode anotar mais ou enviar pra equipe.");
  }

  async function removeNote(id: string) {
    if (!window.confirm("Tirar este ajuste da lista?")) return;
    setErr(null);
    const res = await fetch(`/api/aprovar/${p.token}/ajustes/${id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceKey: deviceKey.current }),
    }).catch(() => null);
    if (!res?.ok) {
      const d = await res?.json().catch(() => null);
      setErr(d?.error ?? "Não deu certo. Tente de novo.");
      return;
    }
    setAdjs((list) => list.filter((x) => x.id !== id));
  }

  // approve: aprova (com ajuste anotado o servidor pede confirmação → force).
  // send: manda pra equipe todos os ajustes anotados.
  async function act(action: "approve" | "send", force = false) {
    setErr(null); setOkMsg(null);
    if (!hasName()) return;
    setBusy(true);
    rememberName();
    const res = await fetch(`/api/aprovar/${p.token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, name: name.trim(), force }),
    }).catch(() => null);
    setBusy(false);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) {
      if (data?.code === "HAS_ADJUSTMENTS") {
        setConfirmInfo({ count: data.count, authors: data.authors });
        setMode("confirm");
        return;
      }
      setErr(data?.error ?? "Não deu certo. Tente de novo.");
      return;
    }
    const now = new Date().toISOString();
    setAdjs((list) => list.map((a) => (a.sentAt ? a : { ...a, sentAt: now })));
    setStatus(data.status);
    setSentCount(data.count ?? 0);
    setDone(action === "approve" ? "approve" : "adjust");
    setMode("idle");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // Um ajuste da lista. `jump`: o rótulo do arquivo leva o carrossel até ele.
  function adjItem(a: AdjustmentView, jump: boolean) {
    const canEdit = pending && !a.sentAt && mine.includes(a.id);
    const fi = jump && a.fileId ? p.files.findIndex((f) => f.id === a.fileId) : -1;
    return (
      <div key={a.id} className={`adj ${a.doneAt ? "done" : a.sentAt ? "sent" : ""}`}>
        <div className="ah">
          <b>{a.authorName}</b>
          {a.fileLabel
            ? (fi >= 0 ? <button type="button" className="fl" onClick={() => goTo(fi)}>{a.fileLabel}</button> : <span className="fl">{a.fileLabel}</span>)
            : <span>peça toda</span>}
          <span>{fmt(a.createdAt)}{a.late ? " · chegou depois" : ""}</span>
          <span className="st">{a.doneAt ? "✓ feito" : a.sentAt ? "com a equipe" : "anotado"}</span>
        </div>
        {a.text}
        {canEdit && (
          <div className="acts">
            <button type="button" onClick={() => startNote(a.id)}>corrigir</button>
            <button type="button" onClick={() => void removeNote(a.id)}>tirar</button>
          </div>
        )}
      </div>
    );
  }

  // Aprova (ou desfaz) UM item. Quando todos estão aprovados e não há ajuste
  // anotado, fecha a aprovação da peça sozinho.
  async function approveItem(itemId: string, undo = false) {
    setErr(null); setOkMsg(null);
    if (!hasName()) return;
    setBusy(true);
    rememberName();
    const res = await fetch(`/api/aprovar/${p.token}/peca`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, name: name.trim(), undo }),
    }).catch(() => null);
    setBusy(false);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) { setErr(data?.error ?? "Não deu certo. Tente de novo."); return; }
    setPicks(data.picks);
    if (!undo && data.all && open.length === 0) { void act("approve"); return; }
    if (!undo) {
      const next = p.files.findIndex((f, i) => i > idx && !data.picks.some((x: { id: string }) => x.id === f.id));
      if (next >= 0 && p.files.some((f) => f.id === itemId)) goTo(next);
    }
  }

  // Botões de um item: aprovar este / pedir ajuste nele (ou desfazer).
  function itemActs(itemId: string, onAdjust: () => void, noun: string) {
    if (!pending || itemCount < 2) return null;
    const anotados = open.filter((a) => a.fileId === itemId).length;
    return anotados > 0 ? (
      <div className="iact">
        <span className="ialt">✎ {anotados === 1 ? "Ajuste anotado" : `${anotados} ajustes anotados`} {noun === "este texto" ? "neste texto" : "nesta"}</span>
        <button type="button" className="ilink" onClick={onAdjust} disabled={busy}>anotar outro</button>
      </div>
    ) : picked.has(itemId) ? (
      <div className="iact">
        <span className="iok">✓ Você aprovou {noun}</span>
        {/* eslint-disable-next-line react-hooks/refs -- o ref do carrossel só é lido no clique */}
        <button type="button" className="ilink" onClick={() => void approveItem(itemId, true)} disabled={busy}>desfazer</button>
      </div>
    ) : (
      <div className="iact">
        <button type="button" className="ibtn adj" onClick={onAdjust} disabled={busy}>✎ Pedir ajuste {noun === "este texto" ? "neste texto" : "nesta"}</button>
        <button type="button" className="ibtn ok" onClick={() => void approveItem(itemId)} disabled={busy}>✓ Aprovar {noun}</button>
      </div>
    );
  }

  // Um texto 📌: aprovado fica marcado; pendente ganha "ajuste neste texto".
  function textBlock(h: ApprovalText) {
    const n = adjs.filter((a) => a.fileId === h.id).length;
    // Fechado (aprovado antes ou peça aprovada) não oferece nada; aprovado um a
    // um nesta rodada ainda deixa desfazer.
    const closed = h.status === "aprovada" || status === "APROVADO";
    const ok = closed || picked.has(h.id);
    return (
      <div key={h.id} className={`hlitem${ok ? " ok" : ""}`}>
        <div className="hlh">
          {h.label && <b>{h.label}</b>}
          {ok ? <span className="hs ok">✓ Aprovado</span>
            : h.status === "alteracao" ? <span className="hs alt">✎ Voltou com ajuste</span>
            : null}
          {n > 0 && <span className="hs alt">✎ {n}</span>}
        </div>
        {h.status === "alteracao" && h.note && <div className="hln">Você pediu: {h.note}</div>}
        <div className="pre" style={{ color: "var(--ink)" }}><RichMessageBody text={h.text} linkMode="short" linkClassName="acc" /></div>
        {pending && !closed && h.label && (itemActs(h.id, () => startNote(undefined, h.id), "este texto") ?? (
          <button type="button" className="hlbtn" onClick={() => startNote(undefined, h.id)}>✎ Pedir ajuste neste texto</button>
        ))}
      </div>
    );
  }

  const statusChip =
    status === "APROVADO" ? <span className="chip ok">✓ Aprovada</span>
    : status === "AGUARDANDO_CLIENTE" ? <span className="chip warn">● Esperando sua aprovação</span>
    : <span className="chip">Em ajuste pela equipe</span>;

  return (
    <div className="ap" style={brandVars(p.brand.color)}>
      <style>{SHELL_CSS + STYLE}</style>
      {reading?.text !== undefined && reading && (
        <div className="reader" role="dialog" aria-label={reading.fileName}>
          <div className="rbar">
            <b>{reading.fileName.replace(/\.[a-z0-9]{2,8}$/i, "")}</b>
            <button type="button" onClick={() => setReadId(null)}>Fechar</button>
          </div>
          {reading.textKind === "md"
            ? <div className="paper"><MarkdownDoc text={reading.text} className="in" /></div>
            : <div className="paper txt"><div className="in">{reading.text}</div></div>}
        </div>
      )}
      <div className="apw">
        <BrandBar brand={p.brand} label="Aprovação de peças">
          {/* Portal no topo: embaixo ele se confundia com aprovar/ajustar. */}
          <PortalAcesso
            aprovacoes={p.pendencias.aprovacoes}
            temAcesso={p.pendencias.temAcesso}
            agencia={p.pendencias.agencia}
            origem={{ kind: "aprovacao", token: p.token }}
          />
        </BrandBar>
        <div className="eyebrow">
          {p.clientName && <span>{p.clientName}</span>}
          {statusChip}
          {p.round > 1 && <span className="chip">Versão {p.round}</span>}
        </div>
        <h1>{p.title}</h1>
        <div className="sub">
          {p.sentAt && <>Enviada em {fmt(p.sentAt)}</>}
          {p.dueDate && (
            p.originalDueDate && fmtDate(p.originalDueDate) !== fmtDate(p.dueDate)
              ? <> · previsão de entrega <s>{fmtDate(p.originalDueDate)}</s> <b>{fmtDate(p.dueDate)}</b> (mudou pelos ajustes pedidos)</>
              : <> · publicação prevista {fmtDate(p.dueDate)}</>
          )}
        </div>

        {done === "approve" && (
          <div className="banner ok">✅ Aprovada! Obrigado, {name.split(" ")[0]}. A equipe já foi avisada.</div>
        )}
        {done === "adjust" && (
          <div className="banner info">
            ✏️ {sentCount ? `${ajustes(sentCount)} enviado${sentCount === 1 ? "" : "s"}` : "Ajustes enviados"} pra equipe. A nova versão chega pelo grupo do WhatsApp.
            Lembrou de mais alguma coisa? Toque em “Esqueci uma coisa”, aqui embaixo.
          </div>
        )}
        {!done && status === "APROVADO" && (
          <div className="banner ok">
            ✓ Aprovada{p.approvedByName ? ` por ${p.approvedByName}` : ""}{p.approvedAt ? ` em ${fmt(p.approvedAt)}` : ""}.
          </div>
        )}
        {!done && status !== "APROVADO" && status !== "AGUARDANDO_CLIENTE" && (
          <div className="banner info">A equipe está trabalhando nos ajustes. A nova versão chega pelo grupo do WhatsApp. Lembrou de mais alguma coisa? Toque em “Esqueci uma coisa”.</div>
        )}

        {/* Desktop: arte grande à esquerda (fixa ao rolar), texto e conversa à
            direita. Celular: uma coluna, arte primeiro. */}
        {(p.history.length > 0 || p.round > 1) && (
          <div className="tabs" role="tablist">
            {([["pecas", "Peças"], ["mudou", "O que mudou"], ["hist", "Histórico"]] as const).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>
        )}

        {tab === "pecas" && p.round > 1 && (
          <button type="button" className="mudoulink" onClick={() => setTab("mudou")}>
            Versão {p.round} · veja o que mudou desde a anterior →
          </button>
        )}

        {tab === "pecas" && (
        <div className="lay">
          <div className="cmed">
        {p.files.length > 0 ? (
          <>
            <div className="carw">
            <div className="car" ref={carRef} onScroll={onScroll}>
              {p.files.map((f, i) => (
                <div className={`slide${f.text !== undefined ? " read" : ""}`} key={f.id}>
                  <div className="tags">
                    {p.files.length > 1 && <span className="tag">{i + 1}/{p.files.length}</span>}
                    {fmtOf[f.id] && <span className={`tag ${fmtOf[f.id]}`}>{fmtOf[f.id] === "story" ? "Stories" : "Feed"}</span>}
                    {countFor(f.id) > 0 && <span className="tag adjn">✎ {countFor(f.id)}</span>}
                    {(f.status === "alteracao" || f.status === "reprovada") && !f.prev && (
                      <span className="tag adjn">{f.status === "reprovada" ? "✕ Reprovada · em ajuste" : "✎ Em alteração"}</span>
                    )}
                    {f.prev && <span className="tag nv">{before[f.id] ? "Versão anterior" : "Versão nova"}</span>}
                    {picked.has(f.id) && <span className="tag nv">✓ aprovada</span>}
                  </div>
                  {f.prev && /^image\//i.test(f.prev.mimeType) && f.mimeType.startsWith("image/") && (
                    <div className="vt" role="group" aria-label="Comparar versões">
                      <button type="button" className={before[f.id] ? "on" : ""} onClick={() => setBefore((m) => ({ ...m, [f.id]: true }))}>Antes</button>
                      <button type="button" className={before[f.id] ? "" : "on"} onClick={() => setBefore((m) => ({ ...m, [f.id]: false }))}>Agora</button>
                    </div>
                  )}
                  {f.stream && !streamFail[f.id]
                    ? <a className="dl" href={`${f.stream}?download=1`} download aria-label={`Baixar ${f.fileName}`}>⬇ Baixar</a>
                    : f.embed
                    ? <a className="dl" href={f.href} target="_blank" rel="noopener noreferrer">Abrir ↗</a>
                    : <a className="dl" href={`${fileUrl(f.id)}?download=1`} download={f.fileName} aria-label={`Baixar ${f.fileName}`}>⬇ Baixar</a>}
                  {/* Nome sobreposto no rodapé: bom na imagem, mas no vídeo cobre
                      o play e a barra de tempo — ali o nome fica só embaixo do carrossel. */}
                  {f.text === undefined && !f.embed && !f.mimeType.startsWith("video/") && <div className="wm">{f.fileName.replace(/\.[a-z0-9]{2,5}$/i, "")}</div>}
                  {f.stream && !streamFail[f.id] && f.streamType?.startsWith("image/") ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={f.stream}
                      alt={`${p.title}: ${f.fileName}`}
                      loading={i < 2 ? "eager" : "lazy"}
                      onError={() => setStreamFail((m) => ({ ...m, [f.id]: true }))}
                      onLoad={(e) => {
                        const im = e.currentTarget;
                        if (!im.naturalWidth) return;
                        const kind = im.naturalHeight / im.naturalWidth >= 1.6 ? "story" : "feed";
                        setFmtOf((m) => (m[f.id] === kind ? m : { ...m, [f.id]: kind }));
                      }}
                    />
                  ) : f.stream && !streamFail[f.id] ? (
                    <video
                      src={f.stream}
                      controls
                      playsInline
                      preload="metadata"
                      onError={() => setStreamFail((m) => ({ ...m, [f.id]: true }))}
                    />
                  ) : f.embed ? (
                    // Player do próprio Google/YouTube: o vídeo não passa pelo
                    // nosso servidor. Drive exige "qualquer pessoa com o link".
                    <iframe
                      className="emb"
                      src={f.embed}
                      title={f.fileName}
                      allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                      allowFullScreen
                      loading={i < 2 ? "eager" : "lazy"}
                    />
                  ) : f.text !== undefined ? (
                    <>
                      {f.textKind === "md"
                        ? <div className="paper"><MarkdownDoc text={f.text} className="in" /></div>
                        : <div className="paper txt"><div className="in">{f.text}</div></div>}
                      <button type="button" className="full" onClick={() => setReadId(f.id)}>⤢ Ler em tela cheia</button>
                    </>
                  ) : f.mimeType.startsWith("image/") ? (
                    // Versão leve (até 1600 px) pra ver e aprovar; "Baixar" entrega o original.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`${fileUrl(before[f.id] && f.prev ? f.prev.id : f.id)}?v=view`}
                      alt={`${p.title}: ${f.fileName}`}
                      loading={i < 2 ? "eager" : "lazy"}
                      onLoad={(e) => {
                        const im = e.currentTarget;
                        if (!im.naturalWidth) return;
                        const kind = im.naturalHeight / im.naturalWidth >= 1.6 ? "story" : "feed";
                        setFmtOf((m) => (m[f.id] === kind ? m : { ...m, [f.id]: kind }));
                      }}
                    />
                  ) : f.mimeType.startsWith("video/") ? (
                    <video src={f.src ?? fileUrl(f.id)} controls playsInline preload="metadata" />
                  ) : (
                    <div className="doc">
                      <span style={{ fontSize: 28 }}>📄</span>
                      <span style={{ fontSize: 14, wordBreak: "break-all" }}>{f.fileName}</span>
                      <a className="open" href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer">Abrir arquivo ↗</a>
                    </div>
                  )}
                </div>
              ))}
            </div>
            {p.files.length > 1 && (
              <>
                <button type="button" className="arr l" onClick={() => goTo(idx - 1)} disabled={idx === 0} aria-label="Anterior">‹</button>
                <button type="button" className="arr r" onClick={() => goTo(idx + 1)} disabled={idx >= p.files.length - 1} aria-label="Próximo">›</button>
              </>
            )}
            </div>
            {p.files.length > 1 && (
              <>
                <div className="dots">
                  {p.files.map((f, i) => (
                    <button key={f.id} className={`dot ${i === idx ? "on" : ""} ${picked.has(f.id) ? "d-ok" : countFor(f.id) > 0 ? "d-adj" : ""}`} onClick={() => goTo(i)} aria-label={`Ir para o arquivo ${i + 1}`} />
                  ))}
                </div>
                {p.files.filter((x) => !x.embed).length > 1 && (
                  <div className="dlall">
                    <button type="button" onClick={downloadAll} disabled={downloading}>
                      {downloading ? "Baixando…" : `⬇ Baixar todos (${p.files.filter((x) => !x.embed).length})`}
                    </button>
                  </div>
                )}
                <div className="count">{idx + 1} de {p.files.length} · {p.files[idx]?.fileName.replace(/\.[a-z0-9]{2,5}$/i, "")}</div>
              </>
            )}
            {(p.files[idx]?.status === "alteracao" || p.files[idx]?.status === "reprovada") && !p.files[idx]?.prev && (
              <div className="card vnote alt">
                <b>{p.files[idx].status === "reprovada" ? "Reprovada" : "Em alteração"}</b> — a equipe está ajustando esta arte
                {p.files[idx].note ? <>: <i>“{p.files[idx].note}”</i></> : "."}
              </div>
            )}
            {p.files[idx]?.prev && (
              <div className="card vnote">
                <b>Versão nova</b> — refeita a partir do seu pedido{p.files[idx].prev!.note ? <>: <i>“{p.files[idx].prev!.note}”</i></> : "."}
                {/^image\//i.test(p.files[idx].prev!.mimeType) && " Toque em “Antes” pra comparar."}
              </div>
            )}
            {p.files[idx] && itemActs(p.files[idx].id, () => { startNote(); setTarget("file"); }, "esta")}
          </>
        ) : p.highlights.length > 0 ? (
          // Rodada só de texto (ex.: legenda depois das fotos aprovadas): o
          // texto destacado É a peça.
          <div className="card texto">
            <h3>📌 Texto para aprovação</h3>
            {p.highlights.map(textBlock)}
          </div>
        ) : p.description?.trim() ? (
          <div className="card texto">
            <h3>Conteúdo para aprovação</h3>
            <TextoPeca text={p.description} mediaBase={p.mediaBase} />
          </div>
        ) : (
          <div className="card"><div className="pre">A peça ainda não foi anexada. Fale com a agência pelo grupo.</div></div>
        )}

          </div>
          <div className="cinfo">
        {p.highlights.length > 0 && p.files.length > 0 && (
          <div className="card hlbox">
            <h3>📌 Para aprovar</h3>
            {p.highlights.map(textBlock)}
          </div>
        )}
        {adjs.length > 0 && (
          <div className="card adjc">
            <h3>{open.length === adjs.length ? `Ajustes anotados · ${adjs.length}` : `Ajustes desta versão · ${adjs.length}`}</h3>
            {pending && open.length > 0 && (
              <p className="hint" style={{ margin: "0 0 10px" }}>
                Ainda não foram pra equipe. Quando terminarem de anotar, toquem em “Enviar ajustes pra equipe”.
              </p>
            )}
            <div className="adjl">{adjs.map((a) => adjItem(a, true))}</div>
          </div>
        )}
        {p.links.length > 0 && (
          <div className="card">
            <h3>Arquivos e links</h3>
            {p.links.map((l) => {
              const drive = /drive\.google\.com|docs\.google\.com/i.test(l.url);
              return (
                <a key={l.url} className="lk" href={l.url} target="_blank" rel="noopener noreferrer">
                  <span>{drive ? "📁" : "🔗"}</span>
                  <span className="t">{l.title || (drive ? "Pasta no Google Drive" : l.url.replace(/^https?:\/\//, ""))}</span>
                  <span className="go">Abrir ↗</span>
                </a>
              );
            })}
          </div>
        )}

        {p.files.length > 0 && p.description?.trim() && (
          <div className="card">
            <h3>Sobre a peça</h3>
            <TextoPeca text={p.description} mediaBase={p.mediaBase} />
          </div>
        )}

          </div>
        </div>
        )}

        {tab === "mudou" && (
          <div className="tabbody">
            {p.originalDueDate && p.dueDate && fmtDate(p.originalDueDate) !== fmtDate(p.dueDate) && (
              <div className="card prazo">
                <h3>Previsão de entrega</h3>
                <div><s>{fmtDate(p.originalDueDate)}</s> → <b>{fmtDate(p.dueDate)}</b></div>
                <p className="hint" style={{ margin: "6px 0 0" }}>A previsão andou pra dar tempo de fazer os ajustes pedidos.</p>
              </div>
            )}
            {p.files.some((f) => f.prev) && (
              <div className="card">
                <h3>Refeitas nesta versão</h3>
                {p.files.map((f, i) => f.prev && (
                  <div key={f.id} className="vsrow">
                    <button type="button" className="vsth" onClick={() => { setTab("pecas"); setTimeout(() => goTo(i), 50); }} title="Ver no carrossel">
                      {/^image\//i.test(f.prev.mimeType)
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={`${fileUrl(f.prev.id)}?v=thumb`} alt="antes" loading="lazy" className="old" />
                        : <span>📄</span>}
                      <span className="arrow">→</span>
                      {/^image\//i.test(f.mimeType)
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={`${fileUrl(f.id)}?v=thumb`} alt="agora" loading="lazy" />
                        : <span>📄</span>}
                    </button>
                    <div className="pd">
                      <small>{f.fileName.replace(/\.[a-z0-9]{2,5}$/i, "")}</small>
                      <div>{f.prev.note?.trim() ? <>Você pediu: {f.prev.note}</> : "Refeita a partir do seu pedido."}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {p.highlights.some((h) => h.label && h.note) && (
              <div className="card">
                <h3>Textos revisados</h3>
                {p.highlights.filter((h) => h.label && h.note).map((h) => (
                  <div key={h.id} className="hlitem">
                    <div className="hlh"><b>{h.label}</b></div>
                    <div className="hln">Você pediu: {h.note}</div>
                    <div className="pre" style={{ color: "var(--ink)" }}><RichMessageBody text={h.text} linkMode="short" linkClassName="acc" /></div>
                  </div>
                ))}
              </div>
            )}
            {p.previousAdjustments.length > 0 && (
              <div className="card">
                <h3>O que vocês pediram na versão anterior</h3>
                <p className="hint" style={{ margin: "0 0 10px" }}>Confira se ficou como pediram antes de aprovar.</p>
                <div className="adjl">{p.previousAdjustments.map((a) => adjItem(a, false))}</div>
              </div>
            )}
            {p.previous.length > 0 && (
              <div className="card prev">
                <h3>Artes que voltaram pra ajuste</h3>
                {p.previous.map((f) => (
                  <div key={f.id} className="prevrow">
                    <a className="th" href={`/api/aprovar/${p.token}/arquivo/${f.id}`} target="_blank" rel="noopener noreferrer" title={f.fileName}>
                      {/^image\//i.test(f.mimeType)
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={`/api/aprovar/${p.token}/arquivo/${f.id}`} alt="" loading="lazy" />
                        : "📄"}
                      <b className={f.status === "reprovada" ? "rep" : ""}>{f.status === "reprovada" ? "REPROVADA" : "ALTERAR"}</b>
                    </a>
                    <div className="pd">
                      <small>{f.fileName.replace(/\.[a-z0-9]{2,5}$/i, "")}</small>
                      <div>{f.note?.trim() || "Pedido de ajuste (veja a conversa abaixo)."}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {p.approvedBefore.length > 0 && (
              <div className="card">
                <h3>Já aprovadas antes · {p.approvedBefore.length}</h3>
                <p className="hint" style={{ margin: "0 0 10px" }}>Estas não precisam de nada — já estão fechadas.</p>
                <div className="thumbs">
                  {p.approvedBefore.map((f) => (
                    <a key={f.id} href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer" title={f.fileName}>
                      {/^image\//i.test(f.mimeType)
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={`${fileUrl(f.id)}?v=thumb`} alt={f.fileName} loading="lazy" />
                        : <span>{f.fileName.split(".").pop()}</span>}
                    </a>
                  ))}
                </div>
              </div>
            )}
            {p.round <= 1 && !(p.originalDueDate && p.dueDate && fmtDate(p.originalDueDate) !== fmtDate(p.dueDate)) && (
              <div className="card"><div className="hint">Esta é a primeira versão — ainda não mudou nada.</div></div>
            )}
          </div>
        )}

        {tab === "hist" && (
          <div className="tabbody">
            <div className="card">
              <h3>Histórico da peça</h3>
              <ol className="tl">
                {[...p.history].reverse().map((h, i) => {
                  const t = HIST[h.kind];
                  return (
                    <li key={i} className="tli">
                      <span className="c" style={{ borderColor: t.color, background: t.hollow ? "var(--card)" : t.color }} aria-hidden />
                      <div className="w">{fmt(h.at)}{h.round ? ` · versão ${h.round}` : ""}</div>
                      <div className="t">{h.kind === "team" ? p.brand.name : t.title}</div>
                      {h.text && <div className="d">{h.text}</div>}
                      {h.files.length > 0 && (
                        <div className="thumbs">
                          {h.files.map((f) => (
                            <a key={f.id} href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer" title={f.fileName}>
                              {/^image\//i.test(f.mimeType)
                                // eslint-disable-next-line @next/next/no-img-element
                                ? <img src={`${fileUrl(f.id)}?v=thumb`} alt={f.fileName} loading="lazy" />
                                : <span>{f.fileName.split(".").pop()}</span>}
                            </a>
                          ))}
                        </div>
                      )}
                      {h.who && h.kind !== "team" && <small>{h.who}</small>}
                    </li>
                  );
                })}
              </ol>
              <div className="leg">
                {LEGEND.map(([c, l]) => <span key={l}><i style={{ background: c }} />{l}</span>)}
              </div>
            </div>
          </div>
        )}

        <ClientePendencias
          aprovacoes={p.pendencias.aprovacoes}
          chamados={p.pendencias.chamados}
          temAcesso={p.pendencias.temAcesso}
          agencia={p.pendencias.agencia}
          origem={{ kind: "aprovacao", token: p.token }}
          semPortal
        />

        <div className="links">
          {p.panelToken && <Link href={`/c/${p.panelToken}`}>Ver todas as entregas de {p.projectName} →</Link>}
        </div>
        <div className="made">{p.brand.name}</div>
      </div>

      {(pending || afterSend) && (
        <div className="bar">
          <div className="barw">
            {mode === "note" && (
              <>
                <textarea
                  className="f"
                  placeholder={afterSend ? "O que mais precisa mudar?" : "O que precisa mudar? (texto, cor, foto, data…)"}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  autoFocus
                />
                {!editing && noteFor && (
                  <div className="hint">Ajuste no {p.highlights.find((h) => h.id === noteFor)?.label ?? "texto"}.</div>
                )}
                {!editing && !noteFor && p.files.length > 1 && (
                  <>
                    <div className="tgt">
                      <button type="button" className={target === "file" ? "on" : ""} onClick={() => setTarget("file")}>Só no arquivo {idx + 1}</button>
                      <button type="button" className={target === "all" ? "on" : ""} onClick={() => setTarget("all")}>Na peça toda</button>
                    </div>
                    {target === "file" && <div className="hint">Passe o carrossel pra escolher outro arquivo.</div>}
                  </>
                )}
              </>
            )}
            {mode === "confirm" && confirmInfo && (
              <div className="confirm">
                Tem {ajustes(confirmInfo.count)} anotado{confirmInfo.count === 1 ? "" : "s"} por {confirmInfo.authors} que ainda não {confirmInfo.count === 1 ? "foi" : "foram"} pra equipe.
                Aprovar mesmo assim? {confirmInfo.count === 1 ? "Ele vai" : "Eles vão"} junto como observação.
              </div>
            )}
            {(!afterSend || mode === "note") && nameSet && name.trim().length >= 2 ? (
              <div className="who">Você: <b>{name.trim()}</b> · <button type="button" className="ilink" onClick={() => setNameSet(false)}>trocar</button></div>
            ) : (!afterSend || mode === "note") && (
              <input
                className="f"
                placeholder="Seu nome"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
              />
            )}
            {pending && mode === "idle" && itemCount >= 2 && (
              <div className="prog">
                <span><b>{aprovadosN}</b> aprovada{aprovadosN === 1 ? "" : "s"}</span>·
                <span><b>{ajustadosN}</b> com ajuste</span>·
                <span><b>{semDecisao}</b> pra ver</span>
              </div>
            )}
            {err && <div className="err">{err}</div>}
            {okMsg && mode === "idle" && <div className="hint">{okMsg}</div>}
            {mode === "note" ? (
              <div className="row">
                <button className="btn ghost" onClick={() => { setMode("idle"); setEditing(null); setNoteFor(null); setText(""); setErr(null); }} disabled={busy}>Voltar</button>
                <button className="btn warn" onClick={() => void saveNote()} disabled={busy}>
                  {busy ? "Salvando…" : editing ? "Salvar" : afterSend ? "Mandar pra equipe" : "Anotar ajuste"}
                </button>
              </div>
            ) : mode === "confirm" ? (
              <div className="row">
                <button className="btn ghost" onClick={() => setMode("idle")} disabled={busy}>Voltar</button>
                <button className="btn ok" onClick={() => void act("approve", true)} disabled={busy}>{busy ? "Enviando…" : "Aprovar mesmo assim"}</button>
              </div>
            ) : afterSend ? (
              <div className="row">
                <button className="btn ghost" onClick={() => startNote()}>＋ Esqueci uma coisa</button>
              </div>
            ) : open.length > 0 ? (
              // Tem ajuste anotado: o único passo é mandar pra equipe.
              <>
                <button className="btn warn" onClick={() => void act("send")} disabled={busy}>
                  {busy ? "Enviando…" : `Enviar ${ajustes(open.length)} pra equipe`}
                </button>
                <div className="sub">
                  {itemCount >= 2 && semDecisao > 0
                    ? `${semDecisao === 1 ? "A que não tem ajuste conta" : `As ${semDecisao} sem ajuste contam`} como aprovada${semDecisao === 1 ? "" : "s"}. `
                    : ""}
                  <button type="button" className="ilink" onClick={() => startNote()} disabled={busy}>
                    {itemCount >= 2 ? "ajuste que vale pra peça toda" : "anotar outro ajuste"}
                  </button>
                </div>
              </>
            ) : itemCount >= 2 ? (
              // Vários itens: cada um tem seus botões; aqui só o atalho de aprovar o resto.
              <>
                <button className="btn ok" onClick={() => void act("approve")} disabled={busy}>
                  {busy ? "Enviando…" : semDecisao === itemCount ? "✓ Aprovar tudo" : `✓ Aprovar ${semDecisao === 1 ? "a que falta" : `as ${semDecisao} que faltam`}`}
                </button>
                <div className="sub">
                  Ou aprove / peça ajuste em cada uma acima.{" "}
                  <button type="button" className="ilink" onClick={() => startNote()} disabled={busy}>ajuste que vale pra peça toda</button>
                </div>
              </>
            ) : (
              <div className="row">
                <button className="btn ghost" onClick={() => startNote()} disabled={busy}>✎ Pedir ajuste</button>
                <button className="btn ok" onClick={() => void act("approve")} disabled={busy}>{busy ? "Enviando…" : "✓ Aprovar"}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
