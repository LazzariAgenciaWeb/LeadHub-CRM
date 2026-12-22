"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import type { ProjectLead } from "@/lib/project-lead-shared";

type Person = { id: string; name: string };

const AVATAR = [
  "bg-indigo-500 text-white", "bg-emerald-600 text-white", "bg-amber-500 text-slate-950", "bg-rose-500 text-white",
  "bg-sky-500 text-slate-950", "bg-fuchsia-600 text-white", "bg-teal-500 text-slate-950", "bg-orange-500 text-slate-950",
];
// Cor fixa por pessoa (sai do id), igual em todas as telas.
const avatarCls = (id: string) => AVATAR[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % AVATAR.length];
const initials = (n: string) => n.split(/\s+/).filter((x) => /^\p{L}/u.test(x)).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("") || "?";

/** Bolinha com as iniciais do responsável (só mostra). */
export function LeadAvatar({ lead, showName = false }: { lead: Person | null; showName?: boolean }) {
  const label = lead ? `Responsável: ${lead.name}` : "Sem responsável";
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0" title={label}>
      <span role="img" aria-label={label}
        className={`w-6 h-6 shrink-0 rounded-full text-[9px] font-bold flex items-center justify-center ${lead ? avatarCls(lead.id) : "border border-dashed border-slate-500 text-slate-400"}`}>
        {lead ? initials(lead.name) : "?"}
      </span>
      {showName && <span className={`text-xs truncate ${lead ? "text-slate-300" : "text-slate-500"}`}>{lead ? lead.name.split(/\s+/)[0] : "Definir"}</span>}
    </span>
  );
}

/** Mesma bolinha, clicável: escolhe quem puxa o projeto e salva na hora. */
export default function LeadPicker({ projectId, lead, users, compact = false }: { projectId: string; lead: ProjectLead | null; users: Person[]; compact?: boolean }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [picked, setPicked] = useState<string | null>(null);
  const busy = saving || refreshing;
  const shown = busy && picked !== null ? users.find((u) => u.id === picked) ?? null : lead;

  async function choose(id: string) {
    setPicked(id);
    setSaving(true);
    const res = await fetch(`/api/projetos/${projectId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ leadUserId: id || null }),
    }).catch(() => null);
    if (!res?.ok) {
      const data = await res?.json().catch(() => null);
      alert(data?.error ?? "Não consegui trocar o responsável.");
    } else {
      startRefresh(() => router.refresh());
    }
    setSaving(false);
  }

  const known = !lead || users.some((u) => u.id === lead.id);
  return (
    <span className={`group/lead relative inline-flex items-center gap-0.5 min-w-0 max-w-full rounded-md px-1 -mx-1 py-0.5 hover:bg-white/5 focus-within:ring-1 focus-within:ring-indigo-500 ${busy ? "opacity-60" : ""}`}>
      <LeadAvatar lead={shown} showName={!compact} />
      {!compact && <ChevronDown className="w-3 h-3 shrink-0 text-slate-600 group-hover/lead:text-slate-300" />}
      <select
        value={lead && !lead.auto ? lead.id : ""}
        disabled={busy}
        onChange={(e) => void choose(e.target.value)}
        aria-label="Responsável pelo projeto"
        title={lead ? `Responsável: ${lead.name}${lead.auto ? " (única pessoa da equipe)" : ""} — clique pra trocar` : "Definir responsável"}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer text-sm bg-[#0f1623] text-slate-200"
      >
        <option value="">{lead?.auto ? `Automático: ${lead.name} (só tem essa pessoa na equipe)` : "Sem responsável"}</option>
        {!known && lead && !lead.auto && <option value={lead.id}>{lead.name}</option>}
        {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
    </span>
  );
}
