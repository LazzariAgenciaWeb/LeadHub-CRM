"use client";

import { useEffect, useState } from "react";
import { MemoryCard, VoiceCard, ProactiveCard } from "./AssistenteMemoriaVoz";

/**
 * Meu Perfil → Assistente pessoal:
 *  1. Vincular grupo do WhatsApp (pareamento por código)
 *  2. Memória de longo prazo e voz (AssistenteMemoriaVoz.tsx)
 *  3. Acessos ao MCP: chaves com nome (uma por app) + apps autorizados
 *  4. Lembretes do iPhone (conta CalDAV, sincroniza nos dois sentidos)
 */
export default function AssistentePessoalSettings({
  initialLinked,
  assistantInstance,
  instances,
}: {
  initialLinked: boolean;
  assistantInstance: { label: string | null; instanceName: string; phone: string | null } | null;
  instances: { id: string; label: string | null; instanceName: string; phone: string | null; status: string; acceptGroups: boolean }[];
}) {
  const [linked, setLinked] = useState(initialLinked);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [copied, setCopied] = useState<string | null>(null);

  const noGroupInstances = instances.filter((i) => !i.acceptGroups);

  async function gerarCodigo() {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/assistente/pareamento", { method: "POST" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Erro ${res.status}`);
      setCode(await res.json());
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  async function verificar() {
    const res = await fetch("/api/assistente/pareamento");
    if (res.ok) { const j = await res.json(); if (j.linked) { setLinked(true); setCode(null); } else setErr("Ainda não vinculado. Mandou o código no grupo?"); }
  }
  async function desvincular() {
    if (!confirm("Desvincular o grupo do assistente?")) return;
    setBusy(true);
    await fetch("/api/assistente/pareamento", { method: "DELETE" });
    setLinked(false); setBusy(false);
  }
  function copy(text: string, key: string) {
    navigator.clipboard?.writeText(text).then(() => { setCopied(key); setTimeout(() => setCopied(null), 1500); });
  }

  return (
    <>
      {/* ── WhatsApp ── */}
      <section className="bg-[#0f1623] border border-fuchsia-500/20 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1e2d45]">
          <h2 className="text-white font-bold text-sm">🤖 Assistente pessoal no WhatsApp</h2>
          <p className="text-slate-500 text-xs mt-0.5">
            Crie um grupo no WhatsApp só com você (no número de uma instância conectada), gere o código e mande ele no grupo.
            A partir daí, tudo que você mandar ali — texto ou áudio — vira tarefa, lembrete, chamado, anotação ou consulta.
          </p>
        </div>
        <div className="p-5 space-y-4">
          {linked ? (
            <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10">
              <div>
                <div className="text-emerald-300 text-xs font-semibold">✅ Grupo vinculado</div>
                <div className="text-slate-400 text-[11px] mt-0.5">
                  Instância: {assistantInstance?.label ?? assistantInstance?.instanceName ?? "—"}{assistantInstance?.phone ? ` · ${assistantInstance.phone}` : ""}
                </div>
              </div>
              <button onClick={desvincular} disabled={busy} className="text-xs px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-red-300 hover:border-red-500/40 disabled:opacity-40">Desvincular</button>
            </div>
          ) : (
            <>
              <ol className="text-slate-300 text-xs space-y-1.5 list-decimal list-inside">
                <li>No WhatsApp do número da instância, crie um grupo só com você (ex.: "Assistente GoHub").</li>
                <li>Clique em <b>Gerar código</b> abaixo.</li>
                <li>Mande o código como mensagem no grupo. O assistente responde confirmando.</li>
              </ol>
              {noGroupInstances.length > 0 && (
                <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                  ⚠️ Instância(s) com grupos desligados: {noGroupInstances.map((i) => i.label ?? i.instanceName).join(", ")}. Pra parear, ligue "Grupos ON" em Configurações → Instâncias (senão o código nem chega). Depois de vinculado pode desligar de novo: só o grupo do assistente continua chegando, os outros grupos ficam fora da inbox.
                </div>
              )}
              {code ? (
                <div className="px-4 py-3 rounded-lg border border-fuchsia-500/30 bg-fuchsia-500/10 space-y-2">
                  <div className="text-slate-400 text-[10px] uppercase tracking-wide font-semibold">Mande esta mensagem no grupo (vale 15 min)</div>
                  <div className="flex items-center gap-2">
                    <code className="text-white text-lg font-mono tracking-widest">{code.code}</code>
                    <button onClick={() => copy(code.code, "code")} className="text-xs px-2 py-1 rounded bg-[#1a2535] border border-[#253449] text-slate-300 hover:text-white">{copied === "code" ? "Copiado!" : "Copiar"}</button>
                  </div>
                  <button onClick={verificar} className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">Já mandei — verificar</button>
                </div>
              ) : (
                <button onClick={gerarCodigo} disabled={busy} className="px-4 py-2 rounded-lg bg-fuchsia-600 hover:bg-fuchsia-500 text-white text-sm font-medium disabled:opacity-40">
                  {busy ? "Gerando..." : "Gerar código"}
                </button>
              )}
            </>
          )}
          {err && <div className="text-xs px-3 py-2 rounded-lg border text-red-400 bg-red-500/10 border-red-500/20">❌ {err}</div>}
        </div>
      </section>

      <MemoryCard />

      <VoiceCard whatsappLinked={linked} />

      <ProactiveCard />

      <McpAccessCard />

      <IPhoneRemindersCard />
    </>
  );
}

/** Lembretes do iPhone: o GoHub vira uma conta CalDAV com a lista "GoHub". */
function IPhoneRemindersCard() {
  const [state, setState] = useState<{ hasPassword: boolean; server: string; username: string; atividade?: { method: string; path: string; depth: string | null; status: number; createdAt: string }[] } | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => { fetch("/api/assistente/iphone").then(async (r) => { if (r.ok) setState(await r.json()); }).catch(() => {}); }, []);

  async function gerar() {
    if (state?.hasPassword && !confirm("Gerar uma nova senha desconecta o iPhone até você trocar a senha lá. Continuar?")) return;
    setBusy(true);
    try {
      const r = await fetch("/api/assistente/iphone", { method: "POST" });
      const j = await r.json();
      if (!r.ok) { alert(j.error ?? "Falhou"); return; }
      setFresh(j.password); setState({ hasPassword: true, server: j.server, username: j.username });
    } finally { setBusy(false); }
  }
  async function desconectar() {
    if (!confirm("Desconectar? O iPhone para de sincronizar com o GoHub.")) return;
    await fetch("/api/assistente/iphone", { method: "DELETE" });
    setFresh(null); setState((s) => (s ? { ...s, hasPassword: false } : s));
  }
  const copy = (v: string, k: string) => { navigator.clipboard.writeText(v); setCopied(k); setTimeout(() => setCopied(null), 1500); };
  const field = (label: string, value: string, k: string) => (
    <div className="flex items-center gap-2">
      <span className="w-20 text-[11px] text-slate-500">{label}</span>
      <code className="flex-1 bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-white font-mono break-all">{value}</code>
      <button onClick={() => copy(value, k)} className="text-xs px-2 py-1 rounded bg-[#1a2535] border border-[#253449] text-slate-300 hover:text-white">{copied === k ? "Copiado!" : "Copiar"}</button>
    </div>
  );

  return (
    <section className="bg-[#0f1623] border border-[#1e2d45] rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[#1e2d45]">
        <h2 className="text-white font-bold text-sm">📱 Lembretes do iPhone</h2>
        <p className="text-slate-500 text-xs mt-0.5">
          Suas tarefas e lembretes do bloquinho aparecem numa lista <b>GoHub</b> no app Lembretes. Concluiu, editou, criou ou apagou num lado, reflete no outro. Avisos (#aviso), ideias e notas ficam só no GoHub.
        </p>
      </div>
      <div className="px-5 py-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="text-xs text-slate-400">{state?.hasPassword ? "✅ Senha do iPhone ativa" : "Nenhum iPhone conectado."}</div>
          <div className="flex gap-2">
            {state?.hasPassword && <button onClick={desconectar} className="text-xs px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-red-300">Desconectar</button>}
            <button onClick={gerar} disabled={busy} className="text-xs px-3 py-1.5 rounded-lg bg-fuchsia-600 hover:bg-fuchsia-500 text-white disabled:opacity-40">{busy ? "Gerando…" : state?.hasPassword ? "Gerar nova senha" : "Conectar iPhone"}</button>
          </div>
        </div>
        {state?.hasPassword && !fresh && (
          <div className="text-[11px] text-slate-500">
            {state.atividade?.length
              ? <>Última conversa com o iPhone: {new Date(state.atividade[0].createdAt).toLocaleString("pt-BR")} {state.atividade[0].status === 401 ? <span className="text-red-300">· senha recusada — confira usuário/senha no iPhone</span> : state.atividade[0].status >= 400 ? <span className="text-amber-300">· erro {state.atividade[0].status}</span> : <span className="text-emerald-300">· ok</span>}</>
              : "O iPhone ainda não conversou com o GoHub. Confira a conta em Ajustes e abra o app Lembretes."}
            {!!state.atividade?.length && <button onClick={() => setShowLog((v) => !v)} className="ml-2 underline hover:text-slate-300">{showLog ? "esconder detalhes" : "ver detalhes"}</button>}
            {showLog && (
              <div className="mt-2 font-mono text-[10px] bg-[#0a1120] border border-[#1e2d45] rounded-lg p-2 max-h-56 overflow-y-auto space-y-0.5">
                {state.atividade!.map((a, i) => (
                  <div key={i} className={a.status >= 400 ? "text-red-300" : "text-slate-400"}>
                    {new Date(a.createdAt).toLocaleTimeString("pt-BR")} {a.method} {a.path.replace("/api/caldav", "") || "/"} {a.depth ? `d${a.depth}` : ""} → {a.status}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {fresh && state && (
          <div className="space-y-3 rounded-lg border border-fuchsia-500/25 bg-fuchsia-500/5 p-3">
            <div className="space-y-1.5">
              {field("Servidor", state.server, "srv")}
              {field("Usuário", state.username, "usr")}
              {field("Senha", fresh, "pwd")}
            </div>
            <div className="text-[11px] text-amber-200">A senha aparece só agora. Se perder, é só gerar outra.</div>
            <ol className="text-[11px] text-slate-300 space-y-1 list-decimal pl-4">
              <li>No iPhone: <b>Ajustes → Apps → Lembretes → Contas de Lembretes → Adicionar Conta</b> (em iOS mais antigo: Ajustes → Calendário → Contas → Adicionar Conta).</li>
              <li>Toque em <b>Outra → Adicionar Conta CalDAV</b>.</li>
              <li>Cole <b>Servidor</b>, <b>Usuário</b> e <b>Senha</b> acima e toque em Seguinte. Deixe <b>Lembretes</b> ligado.</li>
              <li>Abra o app Lembretes: a lista <b>GoHub</b> aparece em alguns segundos.</li>
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}

type McpKey = { id: string; name: string; createdAt: string | null; lastUsedAt: string | null };
type McpApp = { id: string; name: string; authorizedAt: string; lastUsedAt: string | null };

const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString("pt-BR") : "—");
const fmtUse = (d: string | null) => (d ? `usada ${new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : "nunca usada");

/**
 * Acessos ao MCP do GoHub. Cada app (Claude Code, MUSE…) ganha a sua chave, e
 * cada chave ou app autorizado se bloqueia sozinho, sem derrubar os outros.
 */
function McpAccessCard() {
  const [data, setData] = useState<{ mcpUrl: string; keys: McpKey[]; apps: McpApp[] } | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fresh, setFresh] = useState<{ token: string; mcpUrl: string; name: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  async function load() {
    const r = await fetch("/api/assistente/mcp-token");
    if (!r.ok) { setLoadErr((await r.json().catch(() => ({}))).error ?? `Erro ${r.status}`); return; }
    setData(await r.json());
  }
  useEffect(() => { load().catch(() => setLoadErr("Não consegui carregar os acessos")); }, []);

  async function criar() {
    const n = name.trim();
    if (!n) { setErr("Dê um nome pra chave (ex.: MUSE)"); return; }
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/assistente/mcp-token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: n }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Erro ${r.status}`);
      setFresh({ token: j.token, mcpUrl: j.mcpUrl, name: j.key.name });
      setName("");
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }
  async function bloquear(kind: "key" | "app", id: string, label: string) {
    const msg = kind === "key"
      ? `Bloquear a chave "${label}"? Quem usa essa chave perde o acesso ao GoHub na hora. As outras continuam funcionando.`
      : `Bloquear "${label}"? Esse app perde o acesso ao GoHub e só volta se você autorizar de novo.`;
    if (!confirm(msg)) return;
    setBusy(true);
    await fetch(`/api/assistente/mcp-token?${kind}=${encodeURIComponent(id)}`, { method: "DELETE" });
    await load();
    setBusy(false);
  }
  function copy(text: string, key: string) {
    navigator.clipboard?.writeText(text).then(() => { setCopied(key); setTimeout(() => setCopied(null), 1500); });
  }
  const codeRow = (label: string, value: string, k: string) => (
    <div>
      <div className="text-slate-400 text-[10px] uppercase tracking-wide font-semibold mb-1">{label}</div>
      <div className="flex gap-2">
        <code className="flex-1 bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-2 text-[11px] text-slate-200 font-mono break-all">{value}</code>
        <button onClick={() => copy(value, k)} className="text-xs px-2 rounded bg-[#1a2535] border border-[#253449] text-slate-300 hover:text-white">{copied === k ? "Copiado!" : "Copiar"}</button>
      </div>
    </div>
  );

  const mcpUrl = data?.mcpUrl ?? "";
  const inboxUrl = mcpUrl.replace(/\/api\/mcp$/, "/api/assistente/inbox");

  return (
    <section className="bg-[#0f1623] border border-[#1e2d45] rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-[#1e2d45]">
        <h2 className="text-white font-bold text-sm">🔌 Conectar IAs ao GoHub (MCP)</h2>
        <p className="text-slate-500 text-xs mt-0.5">
          Claude, MUSE ou qualquer app que aceite MCP pode criar tarefas, chamados, anotações e consultar clientes no GoHub, em seu nome.
          Crie <b>uma chave para cada app</b>: assim você bloqueia um sem derrubar os outros.
        </p>
      </div>
      <div className="p-5 space-y-5">
        {loadErr && <div className="text-xs px-3 py-2 rounded-lg border text-red-400 bg-red-500/10 border-red-500/20">❌ {loadErr}</div>}

        {/* Chaves */}
        <div className="space-y-2">
          <div className="text-slate-300 text-xs font-semibold">Chaves</div>
          {data && data.keys.length === 0 && <div className="text-[11px] text-slate-500">Nenhuma chave criada.</div>}
          {data?.keys.map((k) => (
            <div key={k.id} className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-[#1e2d45] bg-[#0b111c]">
              <div className="min-w-0">
                <div className="text-white text-xs font-medium truncate">🔑 {k.name}</div>
                <div className="text-slate-500 text-[11px]">criada {fmtDate(k.createdAt)} · {fmtUse(k.lastUsedAt)}</div>
              </div>
              <button onClick={() => bloquear("key", k.id, k.name)} disabled={busy} className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-red-300 hover:border-red-500/40 disabled:opacity-40">Bloquear</button>
            </div>
          ))}
          <div className="flex gap-2 pt-1">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") criar(); }}
              placeholder="Nome do app (ex.: MUSE)"
              maxLength={60}
              className="flex-1 bg-[#161f30] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-indigo-500/50"
            />
            <button onClick={criar} disabled={busy} className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40">{busy ? "Criando…" : "Criar chave"}</button>
          </div>
          {err && <div className="text-xs px-3 py-2 rounded-lg border text-red-400 bg-red-500/10 border-red-500/20">❌ {err}</div>}
        </div>

        {fresh && (
          <div className="space-y-3 rounded-lg border border-indigo-500/30 bg-indigo-500/5 p-3">
            <div className="px-3 py-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-200">
              Chave <b>{fresh.name}</b> criada. Copie agora: ela não aparece de novo. Trate como senha.
            </div>
            {codeRow("Chave", fresh.token, "tok")}
            {codeRow("App que pede só a URL (a chave vai dentro dela)", `${fresh.mcpUrl}/t/${fresh.token}`, "url")}
            {codeRow("App que pede URL + cabeçalho", fresh.mcpUrl, "base")}
            <div className="text-[11px] text-slate-500 -mt-1">
              Cabeçalho: <code className="text-slate-400">Authorization: Bearer &lt;chave&gt;</code> · transporte HTTP (Streamable HTTP).
            </div>
            {codeRow("Claude Code (terminal)", `claude mcp add --transport http gohub ${fresh.mcpUrl} --header "Authorization: Bearer ${fresh.token}"`, "cmd")}
            {codeRow("App que só aceita comando local (ponte)", `npx -y mcp-remote ${fresh.mcpUrl} --header "Authorization: Bearer ${fresh.token}"`, "npx")}
            <button onClick={() => setFresh(null)} className="text-[11px] text-slate-500 underline hover:text-slate-300">Já copiei, esconder</button>
          </div>
        )}

        {/* Apps autorizados */}
        <div className="space-y-2">
          <div className="text-slate-300 text-xs font-semibold">Apps autorizados</div>
          <div className="text-[11px] text-slate-500">
            Apps que entraram pelo botão <b>Autorizar</b>, sem chave (ex.: claude.ai). Pra conectar um: no app, adicione um conector personalizado com a URL{" "}
            <code className="text-slate-400 break-all">{mcpUrl || "…/api/mcp"}</code>
            {mcpUrl && <button onClick={() => copy(mcpUrl, "ai")} className="ml-1 underline hover:text-slate-300">{copied === "ai" ? "copiado!" : "copiar"}</button>}
            {" "}e clique em Autorizar quando o GoHub abrir.
          </div>
          {data && data.apps.length === 0 && <div className="text-[11px] text-slate-500">Nenhum app autorizado.</div>}
          {data?.apps.map((a) => (
            <div key={a.id} className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-[#1e2d45] bg-[#0b111c]">
              <div className="min-w-0">
                <div className="text-white text-xs font-medium truncate">🤝 {a.name}</div>
                <div className="text-slate-500 text-[11px]">autorizado {fmtDate(a.authorizedAt)} · {fmtUse(a.lastUsedAt)}</div>
              </div>
              <button onClick={() => bloquear("app", a.id, a.name)} disabled={busy} className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-red-300 hover:border-red-500/40 disabled:opacity-40">Bloquear</button>
            </div>
          ))}
        </div>

        {mcpUrl && (
          <details className="text-[11px] text-slate-500">
            <summary className="cursor-pointer hover:text-slate-300">Rotinas externas → bloquinho + WhatsApp (webhook)</summary>
            <div className="mt-2 space-y-1">
              <div>Qualquer chave também serve pra rotinas (Claude agendado, n8n, cron): <code className="text-slate-400">POST {inboxUrl}</code> com header <code className="text-slate-400">Authorization: Bearer &lt;chave&gt;</code>.</div>
              <div>Corpo: <code className="text-slate-400">{"{ title, body?, tags?, link?, kind? (NOTE/TASK/REMINDER/IDEA), dueAt? }"}</code>. Vira item no bloquinho e mensagem no seu grupo. <code className="text-slate-400">onlyNotify: true</code> só avisa, sem guardar.</div>
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
