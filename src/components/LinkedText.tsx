"use client";

import { useMemo, useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";

/**
 * Texto da mensagem com os links vivos: clicáveis, com botãozinho de abrir e
 * de copiar ao lado. Link de acompanhamento de chamado, de aprovação, de
 * reunião — antes era texto morto, e copiar à mão numa URL com token é pedir
 * pra selecionar errado.
 *
 * Só reconhece http(s):// e www. — nada de inventar link onde o cliente
 * escreveu um e-mail ou um "azz.com.br" solto no meio da frase.
 */
const URL_RE = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi;
// Pontuação colada no fim da URL ("...acesse aqui: https://x/y.") não faz parte dela.
const TRAILING = /[.,;:!?)\]}'"»]+$/;

export function LinkedText({ text, className, linkClass }: {
  text: string; className?: string; linkClass?: string;
}) {
  const [copiado, setCopiado] = useState<string | null>(null);

  const partes = useMemo(() => {
    const out: { tipo: "texto" | "link"; valor: string; href?: string }[] = [];
    let ultimo = 0;
    for (const m of text.matchAll(URL_RE)) {
      const bruto = m[0];
      const limpo = bruto.replace(TRAILING, "");
      const inicio = m.index ?? 0;
      if (inicio > ultimo) out.push({ tipo: "texto", valor: text.slice(ultimo, inicio) });
      out.push({ tipo: "link", valor: limpo, href: limpo.startsWith("www.") ? `https://${limpo}` : limpo });
      // a pontuação removida volta pro texto
      const sobra = bruto.slice(limpo.length);
      if (sobra) out.push({ tipo: "texto", valor: sobra });
      ultimo = inicio + bruto.length;
    }
    if (ultimo < text.length) out.push({ tipo: "texto", valor: text.slice(ultimo) });
    return out;
  }, [text]);

  async function copiar(url: string) {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard API bloqueada (http, permissão) — caminho antigo ainda funciona
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* desistiu: o link segue clicável */ }
      ta.remove();
    }
    setCopiado(url);
    setTimeout(() => setCopiado((c) => (c === url ? null : c)), 1600);
  }

  if (partes.every((p) => p.tipo === "texto")) return <p className={className}>{text}</p>;

  return (
    <p className={className}>
      {partes.map((p, i) =>
        p.tipo === "texto" ? (
          <span key={i}>{p.valor}</span>
        ) : (
          <span key={i} className="inline-flex flex-wrap items-center gap-1 max-w-full align-bottom">
            <a
              href={p.href}
              target="_blank"
              rel="noopener noreferrer"
              className={`underline underline-offset-2 break-all ${linkClass ?? ""}`}
              title={p.href}
            >
              {p.valor}
            </a>
            <button
              type="button"
              onClick={() => copiar(p.href!)}
              title={copiado === p.href ? "Copiado!" : "Copiar link"}
              className="flex-shrink-0 p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-white/15 transition"
            >
              {copiado === p.href
                ? <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                : <Copy className="w-3.5 h-3.5" strokeWidth={2.5} />}
            </button>
            <a
              href={p.href}
              target="_blank"
              rel="noopener noreferrer"
              title="Abrir em nova guia"
              className="flex-shrink-0 p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-white/15 transition"
            >
              <ExternalLink className="w-3.5 h-3.5" strokeWidth={2.5} />
            </a>
          </span>
        )
      )}
    </p>
  );
}

async function copyText(url: string) {
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = url; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch { /* segue só o abrir */ }
    ta.remove();
  }
}

/** Links (http/www) encontrados num texto, já sem a pontuação colada no fim. */
export function extractLinks(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const limpo = m[0].replace(TRAILING, "");
    const href = limpo.startsWith("www.") ? `https://${limpo}` : limpo;
    if (!out.includes(href)) out.push(href);
  }
  return out;
}

/**
 * Só os botões copiar + abrir de um link — pra quando o texto em volta é um
 * botão (título clicável do bloquinho) e não pode ter link dentro.
 */
export function LinkActions({ href, label }: { href: string; label?: string }) {
  const [ok, setOk] = useState(false);
  const host = label ?? (() => { try { return new URL(href).hostname.replace(/^www\./, ""); } catch { return "link"; } })();
  return (
    <span className="inline-flex items-center gap-0.5 flex-shrink-0 text-slate-400" title={href}>
      <span className="text-[10px] max-w-[110px] truncate">{host}</span>
      <button type="button" onClick={async (e) => { e.stopPropagation(); await copyText(href); setOk(true); setTimeout(() => setOk(false), 1600); }}
        title={ok ? "Copiado!" : "Copiar link"} className="p-0.5 rounded hover:bg-white/15 hover:text-white">
        {ok ? <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={2.5} /> : <Copy className="w-3.5 h-3.5" strokeWidth={2.5} />}
      </button>
      <a href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} title="Abrir em nova guia" className="p-0.5 rounded hover:bg-white/15 hover:text-white">
        <ExternalLink className="w-3.5 h-3.5" strokeWidth={2.5} />
      </a>
    </span>
  );
}
