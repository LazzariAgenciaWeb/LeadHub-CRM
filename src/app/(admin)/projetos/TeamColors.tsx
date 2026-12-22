"use client";

import { createContext, useContext, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, X } from "lucide-react";
import { PERSON_COLORS, colorCls, fallbackColor } from "@/lib/person-color";

const Ctx = createContext<Record<string, string>>({});

/** Cor de cada pessoa (id → chave da paleta) pras bolinhas da tela. */
export function TeamColorsProvider({ colors, children }: { colors: Record<string, string>; children: React.ReactNode }) {
  return <Ctx.Provider value={colors}>{children}</Ctx.Provider>;
}

export function usePersonColorCls(id: string | undefined): string {
  const colors = useContext(Ctx);
  return id ? colorCls(colors[id] ?? fallbackColor(id)) : "";
}

export const initials = (n: string) =>
  n.split(/\s+/).filter((x) => /^\p{L}/u.test(x)).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("") || "?";

/** Botão "Cores da equipe": escolhe a cor da bolinha de cada pessoa. */
export default function TeamColorsButton({ users }: { users: { id: string; name: string; avatarColor: string | null }[] }) {
  const colors = useContext(Ctx);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const busy = saving || refreshing;

  async function pick(id: string, color: string | null) {
    setSaving(true);
    const res = await fetch(`/api/users/${id}/color`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ color }),
    }).catch(() => null);
    if (res?.ok) startRefresh(() => router.refresh());
    else alert((await res?.json().catch(() => null))?.error ?? "Não consegui trocar a cor.");
    setSaving(false);
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="text-slate-400 hover:text-white text-sm" title="Escolher a cor da bolinha de cada pessoa">
        🎨 Cores da equipe
      </button>
      {open && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setOpen(false)} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Cores da equipe" onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-xl border border-[#1e2d45] bg-[#0a0f1a] p-5">
            <div className="flex items-start justify-between gap-4 mb-4">
              <div>
                <h2 className="text-white font-semibold">Cores da equipe</h2>
                <p className="text-xs text-slate-500 mt-0.5">Clique numa cor pra trocar a bolinha da pessoa. Vale pra todo mundo da empresa.</p>
              </div>
              <button type="button" autoFocus onClick={() => setOpen(false)} className="text-slate-500 hover:text-white" aria-label="Fechar"><X className="w-4 h-4" /></button>
            </div>
            <ul className={`divide-y divide-[#1e2d45] ${busy ? "opacity-60 pointer-events-none" : ""}`}>
              {users.map((u) => {
                const current = colors[u.id] ?? fallbackColor(u.id);
                return (
                  <li key={u.id} className="py-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span className={`w-7 h-7 shrink-0 rounded-full text-[10px] font-bold flex items-center justify-center ${colorCls(current)}`}>{initials(u.name)}</span>
                    <span className="flex-1 min-w-[8rem] text-sm text-slate-200 truncate">{u.name}</span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      {PERSON_COLORS.map((c) => {
                        const other = users.find((x) => x.id !== u.id && colors[x.id] === c.key);
                        const label = `${c.label}${other ? ` (em uso: ${other.name})` : ""}`;
                        return (
                          <button key={c.key} type="button" disabled={busy} onClick={() => void pick(u.id, c.key)} title={label}
                            aria-label={`${u.name}: ${label}`} aria-pressed={current === c.key}
                            className={`w-5 h-5 rounded-full flex items-center justify-center hover:ring-2 hover:ring-white/60 ${c.cls} ${other ? "opacity-30" : ""}`}>
                            {current === c.key && <Check className="w-3 h-3" />}
                          </button>
                        );
                      })}
                    </span>
                    <button type="button" disabled={busy || !u.avatarColor} onClick={() => void pick(u.id, null)}
                      className="w-16 text-right text-[11px] text-indigo-300 hover:text-indigo-200 disabled:text-slate-600" title="Voltar pra cor automática">
                      {u.avatarColor ? "Automática" : "automática"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
