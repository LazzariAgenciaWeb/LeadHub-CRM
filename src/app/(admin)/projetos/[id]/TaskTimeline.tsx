"use client";

import { formatBrazilDateTime } from "@/lib/datetime";

/**
 * Linha do tempo da tarefa (coluna da direita): marcos do ciclo de produção e
 * aprovação com um círculo colorido, data e hora. Monta a partir do feed de
 * ações (ProjectTaskEvent) e dos ajustes enviados pelo cliente.
 *
 * Cores: cinza criada · azul produção · âmbar com o cliente · vermelho ajuste
 * pedido · verde aprovado/feito · violeta prazo mudou. Círculo vazado = marco
 * menor (cliente abriu, lembrete, ajuste feito).
 */

export type TimelineEvent = {
  id: string; type: string; fromText: string | null; toText: string | null;
  authorName: string | null; byClient: boolean; createdAt: string;
};
export type TimelineAdjustment = {
  id: string; round: number; authorName: string; text: string; fileId: string | null; fileLabel: string | null;
  sentAt: string | null; late: boolean; doneAt: string | null; doneByName: string | null;
};

const C = {
  slate: "#94a3b8", blue: "#60a5fa", amber: "#fbbf24", rose: "#fb7185", emerald: "#34d399", violet: "#a78bfa",
};
// Cores dos status personalizados (FLOW_COLORS) em hex.
const FLOW_HEX: Record<string, string> = {
  slate: "#94a3b8", sky: "#38bdf8", blue: "#60a5fa", indigo: "#818cf8", violet: "#a78bfa", fuchsia: "#e879f9",
  rose: "#fb7185", orange: "#fb923c", amber: "#fbbf24", teal: "#2dd4bf", emerald: "#34d399",
};
const PHASE: Record<string, { label: string; color: string }> = {
  NOVA:               { label: "A fazer",       color: C.slate },
  EM_PRODUCAO:        { label: "Em produção",   color: C.blue },
  AGUARDANDO_CLIENTE: { label: "Com o cliente", color: C.amber },
  APROVADO:           { label: "Concluída",     color: C.emerald },
};

type Item = {
  key: string; at: string; color: string; hollow?: boolean;
  title: string; detail?: string | null; quotes?: string[]; who?: string | null;
};

const fmtDia = (iso: string | null) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "";

const near = (a: string, b: string, ms: number) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) < ms;

export function buildTimeline(events: TimelineEvent[], adjustments: TimelineAdjustment[]): Item[] {
  const items: Item[] = [];
  const who = (e: TimelineEvent) => (e.byClient ? `${e.authorName ?? "Cliente"} (cliente)` : e.authorName);
  const versions = events.filter((e) => e.type === "VERSION");

  for (const e of events) {
    const base = { key: e.id, at: e.createdAt, who: who(e) };
    switch (e.type) {
      case "CREATED":
        items.push({ ...base, color: C.slate, title: "Tarefa criada" });
        break;
      case "STATUS": {
        const to = PHASE[e.toText ?? ""] ?? PHASE.NOVA;
        const back = e.fromText === "AGUARDANDO_CLIENTE" && e.toText === "EM_PRODUCAO";
        // Envio pra aprovação já tem o próprio marco.
        if (e.toText === "AGUARDANDO_CLIENTE" && events.some((x) => x.type === "APPROVAL_SENT" && near(x.createdAt, e.createdAt, 5000))) break;
        items.push({ ...base, color: to.color, title: back ? "Voltou para produção" : e.toText === "EM_PRODUCAO" ? "Entrou em produção" : to.label });
        break;
      }
      case "FLOW_STATUS": {
        const [nome, cor] = (e.toText ?? "").split("|");
        items.push({ ...base, color: FLOW_HEX[cor] ?? C.blue, title: nome || "Status", detail: e.fromText ? `antes: ${e.fromText}` : null });
        break;
      }
      case "APPROVAL_SENT": {
        const files = (e.fromText ?? "").split(",").filter(Boolean).length;
        const [rodada, ...resto] = (e.toText ?? "").split(" · ");
        const reenvio = resto.includes("reenviada");
        items.push({
          ...base, color: C.amber, hollow: reenvio,
          title: reenvio ? `Reenviado · ${rodada.toLowerCase()}` : `Enviado para aprovação · ${rodada.toLowerCase()}`,
          detail: [files ? `${files} arquivo${files === 1 ? "" : "s"}` : null, ...resto.filter((x) => x !== "reenviada")].filter(Boolean).join(" · ") || null,
        });
        break;
      }
      case "APPROVAL_VIEWED":
      case "APPROVAL_REVISIT":
        items.push({ ...base, who: null, color: C.amber, hollow: true, title: e.type === "APPROVAL_VIEWED" ? "Cliente abriu o link" : "Cliente voltou ao link", detail: e.toText });
        break;
      case "APPROVAL_NUDGE":
        items.push({ ...base, who: null, color: C.amber, hollow: true, title: "Lembrete no grupo", detail: e.toText });
        break;
      case "DUE":
        items.push({
          ...base, color: C.violet,
          title: e.toText ? (e.fromText ? "Prazo mudou (à mão)" : "Prazo definido") : "Prazo removido",
          detail: e.toText ? (e.fromText ? `${fmtDia(e.fromText)} → ${fmtDia(e.toText)}` : fmtDia(e.toText)) : null,
        });
        break;
      case "DUE_ADJUST": {
        const [novo, itens, dias] = (e.toText ?? "").split("|");
        const n = Number(itens) || 1;
        items.push({
          ...base, who: null, color: C.violet, title: "Prazo recalculado",
          detail: `${fmtDia(e.fromText)} → ${fmtDia(novo)} · ${n} ${n === 1 ? "peça" : "peças"} × ${dias} dias úteis · motivo: alteração do cliente`,
        });
        break;
      }
      case "ITEM_APPROVED":
      case "ITEM_UNAPPROVED": {
        const [label] = (e.toText ?? "").split("|");
        items.push({ ...base, color: e.type === "ITEM_APPROVED" ? C.emerald : C.slate, hollow: true, title: e.type === "ITEM_APPROVED" ? `Cliente aprovou ${label}` : `Cliente desfez a aprovação de ${label}` });
        break;
      }
      case "ASSIGNEE":
        items.push({ ...base, color: C.slate, hollow: true, title: e.toText ? `Responsável: ${e.toText}` : "Sem responsável" });
        break;
      case "VERSION":
        items.push({ ...base, color: C.emerald, hollow: true, title: "Nova versão", detail: e.fromText ? `${e.toText} (substitui ${e.fromText})` : e.toText });
        break;
      case "DRIVE_IMPORT":
        items.push({ ...base, color: C.blue, hollow: true, title: "Artes trazidas do Drive", detail: e.toText });
        break;
      case "ATTACH_STATUS": {
        const [st, ...nome] = (e.toText ?? "").split("|");
        if (st === "aprovada") items.push({ ...base, color: C.emerald, hollow: true, title: "Arte aprovada", detail: nome.join("|") });
        else if (st === "alteracao" || st === "reprovada") items.push({ ...base, color: C.rose, hollow: true, title: st === "reprovada" ? "Arte reprovada" : "Arte com alteração", detail: nome.join("|") });
        break;
      }
      case "COMMENT":
        // Aprovação do cliente; os pedidos de ajuste vêm dos próprios ajustes.
        if (e.byClient && (e.toText ?? "").startsWith("✓ Aprovado")) {
          const [, ...obs] = (e.toText ?? "").split("\n");
          items.push({ ...base, color: C.emerald, title: "Aprovado pelo cliente", quotes: obs.filter((x) => x.trim()).slice(0, 6) });
        }
        break;
    }
  }

  // Ajustes enviados juntos = um marco; "esqueci uma coisa" = marco próprio.
  const groups = new Map<string, TimelineAdjustment[]>();
  for (const a of adjustments) {
    if (!a.sentAt) continue;
    const k = a.late ? `late-${a.id}` : `${a.round}-${a.sentAt.slice(0, 19)}`;
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  for (const [k, list] of groups) {
    const authors = [...new Set(list.map((a) => a.authorName))].join(", ");
    items.push({
      key: `adj-${k}`, at: list[0].late ? list[0].sentAt! : list[0].sentAt!, color: C.rose, hollow: list[0].late,
      title: list[0].late ? "Mais um ajuste (depois do envio)" : `Ajuste pedido · ${list.length} ${list.length === 1 ? "item" : "itens"}`,
      quotes: list.map((a) => `${a.fileLabel ?? "Peça toda"}: ${a.text}`),
      who: `${authors} (cliente)`,
    });
  }
  // Ajuste feito: a "Nova versão" já conta quando veio de um arquivo trocado.
  const done = new Map<string, TimelineAdjustment[]>();
  for (const a of adjustments) {
    if (!a.doneAt || versions.some((v) => near(v.createdAt, a.doneAt!, 15000))) continue;
    const k = a.doneAt.slice(0, 16);
    done.set(k, [...(done.get(k) ?? []), a]);
  }
  for (const [k, list] of done) {
    items.push({
      key: `done-${k}`, at: list[0].doneAt!, color: C.emerald, hollow: true,
      title: `Ajuste feito${list.length > 1 ? ` · ${list.length}` : ""}`,
      detail: list.map((a) => a.fileLabel ?? "peça toda").join(", "),
      who: list[0].doneByName,
    });
  }

  return items.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

/** Tempo com o cliente = do envio até a resposta dele (aprovação ou ajustes), somado. */
function clockOf(events: TimelineEvent[], adjustments: TimelineAdjustment[], status: string) {
  const sends = events.filter((e) => e.type === "APPROVAL_SENT" && !(e.toText ?? "").includes("reenviada")).map((e) => new Date(e.createdAt).getTime());
  const answers = [
    ...events.filter((e) => e.type === "COMMENT" && e.byClient && (e.toText ?? "").startsWith("✓ Aprovado")).map((e) => new Date(e.createdAt).getTime()),
    ...adjustments.filter((a) => a.sentAt && !a.late).map((a) => new Date(a.sentAt!).getTime()),
  ].sort((a, b) => a - b);
  const created = events.find((e) => e.type === "CREATED");
  const start = created ? new Date(created.createdAt).getTime() : sends[0];
  if (!start) return null;
  const now = Date.now();
  let client = 0;
  sends.forEach((s, i) => {
    const next = sends[i + 1] ?? Infinity;
    const ans = answers.find((a) => a >= s && a < next);
    const end = ans ?? (i === sends.length - 1 && status === "AGUARDANDO_CLIENTE" ? now : null);
    if (end) client += end - s;
  });
  const finished = status === "APROVADO" ? Math.max(...events.map((e) => new Date(e.createdAt).getTime())) : now;
  return { team: Math.max(0, finished - start - client), client };
}

function dur(ms: number): string {
  const h = Math.round(ms / 3_600_000);
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} min`;
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

const LEGEND: [string, string][] = [
  [C.slate, "Criada"], [C.blue, "Produção"], [C.amber, "Com o cliente"],
  [C.rose, "Ajuste pedido"], [C.emerald, "Aprovado / feito"], [C.violet, "Prazo"],
];

export default function TaskTimeline({ events, adjustments, status }: { events: TimelineEvent[]; adjustments: TimelineAdjustment[]; status: string }) {
  const items = buildTimeline(events, adjustments);
  const clock = clockOf(events, adjustments, status);

  if (!items.length) return <p className="text-[11px] text-slate-600">Nada registrado ainda.</p>;

  return (
    <div className="space-y-3">
      {clock && clock.client > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border border-[#1e2d45] bg-[#0a0f1a] px-2.5 py-1.5">
            <div className="text-[9px] uppercase tracking-wide text-slate-500">Tempo com a equipe</div>
            <div className="text-[13px] font-semibold text-blue-300">{dur(clock.team)}</div>
          </div>
          <div className="rounded-lg border border-[#1e2d45] bg-[#0a0f1a] px-2.5 py-1.5">
            <div className="text-[9px] uppercase tracking-wide text-slate-500">Tempo com o cliente</div>
            <div className="text-[13px] font-semibold text-amber-300">{dur(clock.client)}</div>
          </div>
        </div>
      )}

      <ol className="relative">
        <span className="absolute left-[9px] top-2 bottom-2 w-0.5 bg-[#1e2d45]" aria-hidden />
        {items.map((it) => (
          <li key={it.key} className="relative pl-7 pb-3.5 last:pb-0">
            <span
              className="absolute left-[3px] top-[3px] w-3.5 h-3.5 rounded-full border-2"
              style={{ borderColor: it.color, background: it.hollow ? "#0b1120" : it.color, boxShadow: "0 0 0 3px #0b1120" }}
              aria-hidden
            />
            <div className="text-[10px] text-slate-500 tabular-nums">{formatBrazilDateTime(it.at)}</div>
            <div className="text-[12.5px] font-semibold text-slate-200 leading-snug">{it.title}</div>
            {it.detail && <div className="text-[11.5px] text-slate-400 break-words">{it.detail}</div>}
            {it.quotes?.map((q, i) => (
              <div key={i} className="mt-1 text-[11.5px] text-slate-200 bg-[#0f1729] border border-[#1e2d45] rounded-md px-2 py-1 whitespace-pre-wrap break-words">{q}</div>
            ))}
            {it.who && <div className="text-[10px] text-slate-600 mt-0.5">{it.who}</div>}
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap gap-x-3 gap-y-1 pt-2 border-t border-[#1e2d45] text-[10px] text-slate-500">
        {LEGEND.map(([c, l]) => (
          <span key={l} className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ background: c }} />{l}</span>
        ))}
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full border border-slate-400" />Marco menor</span>
      </div>
    </div>
  );
}
