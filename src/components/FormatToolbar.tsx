"use client";

import type { RefObject, KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { Bold, Heading, List, ListOrdered } from "lucide-react";

/**
 * Mini editor por cima de um textarea comum: o texto continua sendo texto
 * (seguro pra página pública e pro ClickUp) e a formatação é a de sempre do
 * RichMessageBody — "## Título", "**negrito**", "- item", "1. item".
 * A barra só escreve essas marcas pra quem não quer decorar.
 */

type Sel = { value: string; start: number; end: number };

/** Início e fim das linhas que a seleção toca. */
function lineRange(v: string, start: number, end: number) {
  const a = v.lastIndexOf("\n", start - 1) + 1;
  let b = v.indexOf("\n", end > start && v[end - 1] === "\n" ? end - 1 : end);
  if (b === -1) b = v.length;
  return { a, b };
}

const BULLET = /^(\s*)[-*•]\s+/;
const NUM = /^(\s*)\d+[.)]\s+/;
const HEAD = /^\s*#{1,3}\s+/;

/** Aplica (ou tira, se todas as linhas já têm) um prefixo em cada linha da seleção. */
function toggleLines(s: Sel, kind: "head" | "bullet" | "num"): Sel {
  const { a, b } = lineRange(s.value, s.start, s.end);
  const lines = s.value.slice(a, b).split("\n");
  const has = (l: string) => (kind === "head" ? HEAD : kind === "bullet" ? BULLET : NUM).test(l);
  const strip = (l: string) => l.replace(HEAD, "").replace(BULLET, "$1").replace(NUM, "$1");
  const all = lines.filter((l) => l.trim()).every(has) && lines.some((l) => l.trim());
  let n = 0;
  const next = lines.map((l) => {
    if (all) return strip(l);
    if (!l.trim() && lines.length > 1) return l;
    const base = strip(l);
    n++;
    return kind === "head" ? `## ${base}` : kind === "bullet" ? `- ${base}` : `${n}. ${base}`;
  }).join("\n");
  const value = s.value.slice(0, a) + next + s.value.slice(b);
  // Seleção vazia numa linha vazia: cursor depois da marca.
  const end = a + next.length;
  return { value, start: s.start === s.end ? end : a, end };
}

function toggleBold(s: Sel): Sel {
  const sel = s.value.slice(s.start, s.end);
  if (!sel) {
    const value = `${s.value.slice(0, s.start)}****${s.value.slice(s.end)}`;
    return { value, start: s.start + 2, end: s.start + 2 };
  }
  // Já está em negrito (marcas por fora ou dentro da seleção): tira.
  if (s.value.slice(s.start - 2, s.start) === "**" && s.value.slice(s.end, s.end + 2) === "**") {
    const value = s.value.slice(0, s.start - 2) + sel + s.value.slice(s.end + 2);
    return { value, start: s.start - 2, end: s.end - 2 };
  }
  if (/^\*\*[\s\S]+\*\*$/.test(sel)) {
    const inner = sel.slice(2, -2);
    return { value: s.value.slice(0, s.start) + inner + s.value.slice(s.end), start: s.start, end: s.start + inner.length };
  }
  // Espaço nas pontas fica de fora (senão "** texto**" não vira negrito).
  const lead = sel.match(/^\s*/)![0];
  const trail = sel.match(/\s*$/)![0];
  const core = sel.slice(lead.length, sel.length - trail.length);
  const value = `${s.value.slice(0, s.start)}${lead}**${core}**${trail}${s.value.slice(s.end)}`;
  return { value, start: s.start + lead.length + 2, end: s.start + lead.length + 2 + core.length };
}

function apply(ta: HTMLTextAreaElement | null, next: Sel, onChange: (v: string) => void) {
  // O valor vem pelo estado do pai: aplica já (flushSync) pra o cursor não
  // pular pro fim quando o React reescreve o textarea.
  flushSync(() => onChange(next.value));
  if (!ta) return;
  ta.focus();
  ta.setSelectionRange(next.start, next.end);
}

const readSel = (ta: HTMLTextAreaElement, value: string): Sel => ({ value, start: ta.selectionStart, end: ta.selectionEnd });

/**
 * Atalhos no textarea: ⌘/Ctrl+B = negrito; Enter numa linha de lista continua
 * a lista (item vazio encerra). `listOnEnter: false` (composer, onde Enter
 * envia) usa Shift+Enter pra isso. Devolve true quando tratou a tecla.
 */
export function formatKeyDown(
  e: KeyboardEvent<HTMLTextAreaElement>,
  value: string,
  onChange: (v: string) => void,
  opts: { listOnEnter: boolean },
): boolean {
  const ta = e.currentTarget;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "b") {
    e.preventDefault();
    apply(ta, toggleBold(readSel(ta, value)), onChange);
    return true;
  }
  const listKey = e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && (opts.listOnEnter ? !e.shiftKey : e.shiftKey);
  if (!listKey || ta.selectionStart !== ta.selectionEnd) return false;
  const pos = ta.selectionStart;
  const a = value.lastIndexOf("\n", pos - 1) + 1;
  const line = value.slice(a, pos);
  const bullet = line.match(/^(\s*)([-*•])\s+/);
  const num = line.match(/^(\s*)(\d+)([.)])\s+/);
  const marker = bullet ? bullet[0] : num ? num[0] : null;
  if (!marker) return false;
  e.preventDefault();
  if (!line.slice(marker.length).trim()) {
    // Item vazio: sai da lista (tira a marca).
    apply(ta, { value: value.slice(0, a) + value.slice(pos), start: a, end: a }, onChange);
    return true;
  }
  const nextMarker = bullet ? `${bullet[1]}${bullet[2]} ` : `${num![1]}${Number(num![2]) + 1}${num![3]} `;
  const ins = `\n${nextMarker}`;
  apply(ta, { value: value.slice(0, pos) + ins + value.slice(pos), start: pos + ins.length, end: pos + ins.length }, onChange);
  return true;
}

export function FormatToolbar({
  textareaRef, value, onChange, className = "", compact = false,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (v: string) => void;
  className?: string;
  compact?: boolean;
}) {
  const run = (fn: (s: Sel) => Sel) => {
    const ta = textareaRef.current;
    if (!ta) return;
    apply(ta, fn(readSel(ta, value)), onChange);
  };
  const btn = "inline-flex items-center gap-1 h-6 px-1.5 rounded text-slate-400 hover:text-white hover:bg-[#1e2d45] text-[11px] font-medium";
  const items: { icon: React.ReactNode; label: string; title: string; fn: (s: Sel) => Sel }[] = [
    { icon: <Heading className="w-3.5 h-3.5" />,     label: "Título",   title: "Título (## no começo da linha)",       fn: (s) => toggleLines(s, "head") },
    { icon: <Bold className="w-3.5 h-3.5" />,        label: "Negrito",  title: "Negrito (⌘/Ctrl+B)",                   fn: toggleBold },
    { icon: <List className="w-3.5 h-3.5" />,        label: "Lista",    title: "Lista com marcadores",                 fn: (s) => toggleLines(s, "bullet") },
    { icon: <ListOrdered className="w-3.5 h-3.5" />, label: "Numerada", title: "Lista numerada (1. 2. 3.)",            fn: (s) => toggleLines(s, "num") },
  ];
  return (
    <div data-format-toolbar className={`flex items-center gap-0.5 ${className}`}>
      {items.map((it) => (
        <button
          key={it.label}
          type="button"
          tabIndex={-1}
          title={it.title}
          aria-label={it.label}
          // mousedown com preventDefault: o textarea não perde o foco nem a seleção.
          onMouseDown={(e) => { e.preventDefault(); run(it.fn); }}
          className={btn}
        >
          {it.icon}
          {!compact && <span>{it.label}</span>}
        </button>
      ))}
    </div>
  );
}
