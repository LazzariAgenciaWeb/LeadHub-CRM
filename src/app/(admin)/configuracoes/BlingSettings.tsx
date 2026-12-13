"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Props {
  companyId: string;
  isSuperAdmin?: boolean;
  companies?: { id: string; name: string }[];
  configured: boolean; // servidor tem BLING_CLIENT_ID/SECRET
  redirectUri: string; // URI que o Diego cadastra no app do Bling
  status: "ACTIVE" | "EXPIRED" | "ERROR" | "DISCONNECTED" | null; // null = nunca conectou
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastError: string | null;
  lastClientsSynced: number;
  lastInvoicesSynced: number;
  autoSync: boolean;
  financeCutoff: string | null; // "YYYY-MM-DD"
  lastSyncReport: any | null;
  flash?: { ok?: boolean; error?: string } | null;
}

const STATUS_META: Record<string, { label: string; cls: string }> = {
  ACTIVE:       { label: "Conectado",   cls: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" },
  EXPIRED:      { label: "Expirado",    cls: "bg-amber-500/10 text-amber-300 border-amber-500/30" },
  ERROR:        { label: "Com erro",    cls: "bg-red-500/10 text-red-300 border-red-500/30" },
  DISCONNECTED: { label: "Desconectado", cls: "bg-slate-500/10 text-slate-300 border-slate-500/30" },
};

const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brDate = (ymd: string) => (ymd ? ymd.split("-").reverse().join("/") : "—");

const CONFLICT_LABEL: Record<string, string> = {
  CNPJ_REPETIDO_GOHUB: "Mesmo CNPJ em mais de um cliente do GoHub",
  CNPJ_REPETIDO_BLING: "Mesmo CNPJ em mais de um contato do Bling",
  CLIENTE_JA_VINCULADO_A_OUTRO: "Cliente já vinculado a outro contato do Bling",
};

export default function BlingSettings({
  companyId,
  isSuperAdmin = false,
  companies = [],
  configured,
  redirectUri,
  status,
  lastSyncAt,
  lastSyncStatus,
  lastError,
  lastClientsSynced,
  lastInvoicesSynced,
  autoSync,
  financeCutoff,
  lastSyncReport,
  flash,
}: Props) {
  const router = useRouter();
  const [syncing, setSyncing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [report, setReport] = useState<any>(lastSyncReport);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [cutoffInput, setCutoffInput] = useState(financeCutoff ?? "");
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [selHere, setSelHere] = useState<Set<string>>(new Set());
  const [selBling, setSelBling] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [createMsg, setCreateMsg] = useState<string | null>(null);

  const connected = status === "ACTIVE" || status === "ERROR";
  const meta = status ? STATUS_META[status] : null;
  const busy = syncing || previewing || creating;

  function changeCompany(newId: string) {
    router.push(`/configuracoes?secao=integracoes-bling${newId ? `&companyId=${newId}` : ""}`);
  }

  // Seletor de empresa (SUPER_ADMIN). Reutilizado no topo e na tela de escolha.
  const companyPicker = isSuperAdmin && companies.length > 0 && (
    <div>
      <label className="block text-slate-400 text-[11px] font-semibold mb-1.5 uppercase tracking-wide">
        Empresa
      </label>
      <select
        value={companyId}
        onChange={(e) => changeCompany(e.target.value)}
        className="w-full max-w-md bg-[#0a1220] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white"
      >
        <option value="">— selecione uma empresa —</option>
        {companies.map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
      </select>
    </div>
  );

  // SUPER_ADMIN ainda não escolheu a empresa → só mostra o seletor.
  if (isSuperAdmin && !companyId) {
    return (
      <div className="p-6 max-w-2xl space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">Bling · ERP</h2>
          <p className="text-slate-400 text-sm mt-1">
            Escolha a empresa que vai conectar o Bling (a <strong>AZZ</strong>).
          </p>
        </div>
        {companyPicker}
      </div>
    );
  }

  // Query string com o companyId — as rotas honram isso pro SUPER_ADMIN (que
  // não tem companyId de sessão). ADMIN cai no companyId da própria sessão.
  const cq = companyId ? `?companyId=${companyId}` : "";

  async function saveSettings(patch: { autoSync?: boolean; financeCutoff?: string | null }) {
    setSavingSettings(true);
    setSettingsMsg(null);
    setError(null);
    try {
      const r = await fetch(`/api/integrations/bling/settings${cq}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const json = await r.json();
      if (!r.ok || !json.ok) throw new Error(json.error ?? "Falha ao salvar");
      setSettingsMsg("Salvo.");
      router.refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleSync() {
    if (
      !confirm(
        financeCutoff
          ? `Sincronizar agora? Vai vincular clientes por CNPJ e espelhar no financeiro as contas do Bling com vencimento a partir de ${brDate(financeCutoff)} (criar, ligar, baixar, cancelar). Tudo fica no histórico como "Integração Bling".`
          : "Sincronizar agora? Sem data de corte, só os vínculos de cliente por CNPJ serão feitos."
      )
    )
      return;
    setSyncing(true);
    setError(null);
    try {
      const r = await fetch(`/api/integrations/bling/sync${cq}`, { method: "POST" });
      const json = await r.json();
      if (!r.ok || !json.ok) throw new Error(json.error ?? "Falha no sync");
      setReport(json.report);
      setPreview(null);
      router.refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSyncing(false);
    }
  }

  async function handlePreview() {
    setPreviewing(true);
    setError(null);
    setPreview(null);
    setCreateMsg(null);
    setSelHere(new Set());
    setSelBling(new Set());
    try {
      const r = await fetch(`/api/integrations/bling/preview${cq}`, { method: "POST" });
      const json = await r.json();
      if (!r.ok || !json.ok) throw new Error(json.error ?? "Falha ao pré-visualizar");
      setPreview(json.preview);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCreateSelected() {
    const n = selHere.size + selBling.size;
    if (!n) return;
    if (!confirm(`Criar ${selHere.size} cliente(s) no GoHub e ${selBling.size} contato(s) no Bling?`)) return;
    setCreating(true);
    setError(null);
    setCreateMsg(null);
    try {
      const r = await fetch(`/api/integrations/bling/clientes${cq}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ createHere: [...selHere], createInBling: [...selBling] }),
      });
      const json = await r.json();
      if (!r.ok || !json.ok) throw new Error(json.error ?? "Falha ao criar");
      setCreateMsg(
        `Criados: ${json.createdHere.length} no GoHub, ${json.createdInBling.length} no Bling.` +
          (json.errors?.length ? ` Erros: ${json.errors.join(" · ")}` : "")
      );
      setSelHere(new Set());
      setSelBling(new Set());
      router.refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCreating(false);
    }
  }

  async function handleDisconnect() {
    if (!confirm("Desconectar o Bling? Os vínculos e cobranças já importados são mantidos, e o sync automático é desligado.")) return;
    setDisconnecting(true);
    try {
      await fetch(`/api/integrations/bling/disconnect${cq}`, { method: "POST" });
      router.refresh();
    } finally {
      setDisconnecting(false);
    }
  }

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };

  const cp = preview?.clientes;
  const fp = preview?.financeiro;
  const actionsOf = (kind: string) => (fp?.actions ?? []).filter((a: any) => a.kind === kind);

  return (
    <div className="p-6 max-w-3xl space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
          Bling · ERP
          {meta && (
            <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${meta.cls}`}>
              {meta.label}
            </span>
          )}
        </h2>
        <p className="text-slate-400 text-sm mt-1">
          O Bling é a fonte do financeiro: o GoHub vincula os clientes por CNPJ e espelha as contas a
          receber (boleto, baixa, cancelamento) e as NFS-e. Nunca cria cliente nem estorna pagamento sozinho.
        </p>
      </div>

      {companyPicker}

      {flash?.ok && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 rounded-xl p-3 text-sm">
          ✅ Bling conectado. Defina a data de corte e use “Pré-visualizar” antes de sincronizar.
        </div>
      )}
      {flash?.error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl p-3 text-sm">
          ❌ Falha ao conectar: {flash.error}
        </div>
      )}

      {!configured && (
        <div className="bg-amber-500/5 border border-amber-500/20 rounded-xl p-4 text-amber-300 text-sm">
          ⚠️ O servidor ainda não tem as credenciais do Bling. Defina{" "}
          <code className="bg-black/30 px-1 rounded">BLING_CLIENT_ID</code> e{" "}
          <code className="bg-black/30 px-1 rounded">BLING_CLIENT_SECRET</code> no{" "}
          <code className="bg-black/30 px-1 rounded">.env</code> e reinicie.
        </div>
      )}

      {/* Passo de cadastro do app no Bling */}
      <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-4 space-y-2">
        <p className="text-slate-300 text-sm font-medium">Link de redirecionamento (cadastrar no app do Bling)</p>
        <div className="flex items-center gap-2">
          <code className="flex-1 text-[12px] text-slate-300 bg-black/30 px-3 py-2 rounded-lg break-all">
            {redirectUri}
          </code>
          <button
            onClick={() => {
              navigator.clipboard.writeText(redirectUri);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
            className="text-xs px-3 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 whitespace-nowrap"
          >
            {copied ? "Copiado!" : "Copiar"}
          </button>
        </div>
        <p className="text-slate-500 text-[11px]">
          No Bling: Central de Extensões → Área do Integrador → criar aplicativo. Cole este link como
          redirecionamento, marque as permissões de Contatos, Contas a Receber, Borderôs, Formas de Pagamento e
          Notas Fiscais de Serviço, e copie o Client ID / Client Secret pro servidor.
        </p>
      </div>

      {/* Configuração do espelho */}
      {connected && (
        <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-4 space-y-4 text-sm">
          <div>
            <label className="block text-slate-300 font-medium mb-1">Data de corte do financeiro</label>
            <p className="text-slate-500 text-[11px] mb-2">
              Só contas a receber com vencimento a partir desta data entram no GoHub. Sem data, o financeiro não
              sincroniza.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={cutoffInput}
                onChange={(e) => setCutoffInput(e.target.value)}
                className="bg-[#0a1220] border border-[#1e2d45] rounded-lg px-3 py-2 text-white"
              />
              <button
                onClick={() => saveSettings({ financeCutoff: cutoffInput || null })}
                disabled={savingSettings || cutoffInput === (financeCutoff ?? "")}
                className="px-3 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 disabled:opacity-50"
              >
                Salvar
              </button>
            </div>
          </div>
          <div className="flex items-start justify-between gap-4 border-t border-slate-700/50 pt-4">
            <div>
              <p className="text-slate-300 font-medium">Sincronizar automaticamente</p>
              <p className="text-slate-500 text-[11px]">
                A cada 30 minutos. Ligue só depois de conferir a pré-visualização e rodar o primeiro sync à mão.
              </p>
            </div>
            <button
              onClick={() => saveSettings({ autoSync: !autoSync })}
              disabled={savingSettings || (!autoSync && !financeCutoff)}
              title={!financeCutoff ? "Defina a data de corte primeiro" : undefined}
              className={`px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap disabled:opacity-50 ${
                autoSync ? "bg-emerald-600 hover:bg-emerald-500 text-white" : "bg-slate-700 hover:bg-slate-600 text-slate-200"
              }`}
            >
              {autoSync ? "Ligado" : "Desligado"}
            </button>
          </div>
          {settingsMsg && <p className="text-emerald-300 text-[12px]">{settingsMsg}</p>}
        </div>
      )}

      {/* Status + última sincronização */}
      {status && (
        <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl p-4 space-y-1 text-sm">
          <Row label="Última sincronização" value={lastSyncAt ? new Date(lastSyncAt).toLocaleString("pt-BR") : "—"} />
          <Row label="Resultado" value={lastSyncStatus ?? "—"} />
          <Row label="Clientes vinculados/atualizados" value={String(lastClientsSynced)} />
          <Row label="Cobranças mexidas" value={String(lastInvoicesSynced)} />
          {lastError && (
            <p className="text-red-300 text-[12px] pt-1 border-t border-slate-700/50 mt-2 whitespace-pre-line">{lastError}</p>
          )}
        </div>
      )}

      {/* Ações */}
      <div className="flex flex-wrap gap-3">
        {!connected ? (
          <a
            href={`/api/integrations/bling/connect${cq}`}
            className={`px-4 py-2 rounded-lg text-sm font-medium ${
              configured
                ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                : "bg-slate-700 text-slate-400 cursor-not-allowed pointer-events-none"
            }`}
          >
            {status === "EXPIRED" || status === "DISCONNECTED" ? "Reconectar Bling" : "Conectar Bling"}
          </a>
        ) : (
          <>
            <button
              onClick={handlePreview}
              disabled={busy}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-60"
            >
              {previewing ? "Analisando… (pode levar 1–2 min)" : "Pré-visualizar"}
            </button>
            <button
              onClick={handleSync}
              disabled={busy}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-60"
            >
              {syncing ? "Sincronizando…" : "Sincronizar agora"}
            </button>
            <a
              href={`/api/integrations/bling/connect${cq}`}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-slate-700 hover:bg-slate-600 text-slate-200"
            >
              Reconectar
            </a>
            <button
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-red-600/80 hover:bg-red-600 text-white disabled:opacity-60"
            >
              {disconnecting ? "Desconectando…" : "Desconectar"}
            </button>
          </>
        )}
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl p-3 text-sm">{error}</div>
      )}

      {/* ── Pré-visualização ── */}
      {preview && (
        <div className="bg-indigo-500/5 border border-indigo-500/30 rounded-xl p-4 text-sm space-y-5">
          <div className="flex items-center justify-between">
            <p className="font-medium text-indigo-200">Pré-visualização (nada foi gravado)</p>
            <span className="text-[11px] text-indigo-300/70">dry-run</span>
          </div>

          {/* Cadastro */}
          <section className="space-y-2">
            <p className="text-slate-200 font-medium">Cadastro de clientes</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <Stat label="Vincular por CNPJ" value={cp.toLinkHere.length} tone="emerald" />
              <Stat label="Já vinculados" value={cp.alreadyLinked} tone="slate" />
              <Stat label="Conflitos" value={cp.conflicts.length} tone={cp.conflicts.length ? "amber" : "slate"} />
              <Stat label="Criar no GoHub?" value={cp.candidatesCreateHere.length} tone="slate" />
              <Stat label="Criar no Bling?" value={cp.candidatesCreateInBling.length} tone="slate" />
              <Stat label="Sem CNPJ aqui" value={cp.skippedNoDoc.length} tone={cp.skippedNoDoc.length ? "amber" : "slate"} />
            </div>
            {!cp.tipoClienteEncontrado && (
              <p className="text-amber-300 text-[12px]">
                O tipo de contato “Cliente” não foi encontrado no Bling — ninguém é proposto pra criar no GoHub.
              </p>
            )}
            <List
              title={`Vão ser vinculados no sync (${cp.toLinkHere.length})`}
              items={cp.toLinkHere.map((x: any) => `${x.companyName} ↔ ${x.blingNome} · ${x.doc}`)}
            />
            <List
              title={`Conflitos — resolver antes (${cp.conflicts.length})`}
              tone="amber"
              items={cp.conflicts.map((c: any) => `${CONFLICT_LABEL[c.tipo] ?? c.tipo} · ${c.doc}: ${c.nomes.join(" / ")}`)}
            />
            <List
              title={`Clientes do GoHub sem CNPJ — não dá pra vincular (${cp.skippedNoDoc.length})`}
              items={cp.skippedNoDoc.map((x: any) => x.companyName)}
            />
            {(cp.candidatesCreateHere.length > 0 || cp.candidatesCreateInBling.length > 0) && (
              <div className="bg-black/20 rounded-lg p-3 space-y-3">
                <p className="text-slate-300 text-[12px]">
                  Marque só o que deve ser criado. O sync nunca cria cadastro sozinho.
                </p>
                <CheckList
                  title={`Clientes do Bling que não existem no GoHub (${cp.candidatesCreateHere.length})`}
                  items={cp.candidatesCreateHere.map((x: any) => ({
                    id: x.blingId,
                    label: `${x.fantasia ? `${x.fantasia} — ` : ""}${x.nome}${x.doc ? ` · ${x.doc}` : " · sem CNPJ"}`,
                  }))}
                  selected={selHere}
                  onToggle={(id) => toggle(selHere, setSelHere, id)}
                />
                <CheckList
                  title={`Clientes do GoHub que não existem no Bling (${cp.candidatesCreateInBling.length})`}
                  items={cp.candidatesCreateInBling.map((x: any) => ({ id: x.companyId, label: `${x.companyName} · ${x.doc}` }))}
                  selected={selBling}
                  onToggle={(id) => toggle(selBling, setSelBling, id)}
                />
                <button
                  onClick={handleCreateSelected}
                  disabled={busy || selHere.size + selBling.size === 0}
                  className="px-3 py-2 rounded-lg text-sm font-medium bg-slate-700 hover:bg-slate-600 text-slate-200 disabled:opacity-50"
                >
                  {creating ? "Criando…" : `Criar marcados (${selHere.size + selBling.size})`}
                </button>
                {createMsg && <p className="text-emerald-300 text-[12px]">{createMsg}</p>}
              </div>
            )}
          </section>

          {/* Financeiro */}
          <section className="space-y-2 border-t border-indigo-500/20 pt-4">
            <p className="text-slate-200 font-medium">
              Financeiro {fp && <span className="text-slate-400 font-normal">· vencimento a partir de {brDate(fp.cutoff)}</span>}
            </p>
            {preview.financeiroAviso && <p className="text-amber-300 text-[12px]">{preview.financeiroAviso}</p>}
            {fp && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <Stat label="Contas lidas" value={fp.contasLidas} tone="slate" />
                  <Stat label="Já iguais" value={fp.jaIguais} tone="slate" />
                  <Stat label="Criar" value={actionsOf("CRIAR").length} tone="emerald" />
                  <Stat label="Ligar a existente" value={actionsOf("VINCULAR").length} tone="emerald" />
                  <Stat label="Baixar" value={actionsOf("BAIXAR").length + actionsOf("CRIAR").filter((a: any) => a.thenPay).length} tone="emerald" />
                  <Stat label="Cancelar" value={actionsOf("CANCELAR").length} tone="amber" />
                  <Stat label="Ajustar valor/venc./boleto" value={actionsOf("ATUALIZAR").length} tone="emerald" />
                  <Stat label="Ligar a serviço" value={actionsOf("DIVIDIR").length} tone="emerald" />
                  <Stat label="Anexar NFS-e" value={actionsOf("NOTA").length} tone="emerald" />
                </div>
                <List
                  title={`Revisar à mão (${fp.review.length})`}
                  tone="amber"
                  open={fp.review.length > 0}
                  items={fp.review.map((r: any) => `${r.cliente ? `${r.cliente}: ` : ""}${r.motivo}`)}
                />
                <List
                  title={`Contas de contatos não vinculados a cliente do GoHub (${fp.semCliente.length})`}
                  tone="amber"
                  items={fp.semCliente.map((s: any) => `${s.nome} · ${s.contas} conta(s) · ${brl(s.totalCents)}`)}
                />
                <List
                  title={`Criar (${actionsOf("CRIAR").length})`}
                  items={actionsOf("CRIAR").map(
                    (a: any) =>
                      `${a.clientName} · ${a.description} · ${brl(a.amountCents)} · venc ${brDate(a.dueDate)}${a.thenPay ? ` · já recebida ${brl(a.thenPay.amountCents)}` : ""}${splitText(a) || (a.clientServiceId ? " · contrato" : " · sem serviço definido")}`
                  )}
                />
                <List
                  title={`Ligar a cobrança existente (${actionsOf("VINCULAR").length})`}
                  items={actionsOf("VINCULAR").map(
                    (a: any) =>
                      `${a.clientName} · ${a.description} · ${brl(a.amountCents)} · ${brDate(a.dueDate)} → BLING:${a.blingId}${a.por === "ULTRA_DOC" ? ` (pelo ${a.externalIdAntes})` : " (valor + vencimento)"}`
                  )}
                />
                <List
                  title={`Baixar (${actionsOf("BAIXAR").length})`}
                  items={actionsOf("BAIXAR").map(
                    (a: any) => `${a.clientName} · ${a.description} · ${brl(a.pay.amountCents)} em ${new Date(a.pay.paidAt).toLocaleDateString("pt-BR", { timeZone: "UTC" })}`
                  )}
                />
                <List
                  title={`Cancelar (${actionsOf("CANCELAR").length})`}
                  items={actionsOf("CANCELAR").map((a: any) => `${a.clientName} · ${a.description} · ${brl(a.amountCents)}`)}
                />
                <List
                  title={`Ajustar (${actionsOf("ATUALIZAR").length})`}
                  items={actionsOf("ATUALIZAR").map((a: any) => {
                    const parts = [];
                    if (a.amountCents !== undefined) parts.push(`valor ${brl(a.antes.amountCents)} → ${brl(a.amountCents)}`);
                    if (a.dueDate) parts.push(`venc ${brDate(a.antes.dueDate)} → ${brDate(a.dueDate)}`);
                    if (a.boletoUrl) parts.push("link do boleto");
                    return `${a.clientName} · ${a.description} · ${parts.join(", ")}`;
                  })}
                />
                <List
                  title={`Ligar a serviço (${actionsOf("DIVIDIR").length})`}
                  items={actionsOf("DIVIDIR").map((a: SplitAction) => `${a.clientName} · ${a.description} · ${brl(a.amountCents)}${splitText(a) || ` → ${a.servico}`}`)}
                />
                <List
                  title={`Anexar NFS-e (${actionsOf("NOTA").length})`}
                  items={actionsOf("NOTA").map((a: any) => `${a.clientName} · ${a.description} · NFS-e ${a.nfseNumero ?? "?"}`)}
                />
                {fp.amostra && (
                  <details className="bg-black/20 rounded-lg px-3 py-2">
                    <summary className="cursor-pointer text-slate-400 text-[12px]">
                      Amostra crua da API do Bling (pra conferir os campos)
                    </summary>
                    <pre className="mt-2 text-[11px] text-slate-400 whitespace-pre-wrap break-all max-h-80 overflow-auto">
                      {JSON.stringify(fp.amostra, null, 2)}
                    </pre>
                  </details>
                )}
              </>
            )}
          </section>

          <button
            onClick={handleSync}
            disabled={busy}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-60"
          >
            {syncing ? "Sincronizando…" : "Confirmar e sincronizar"}
          </button>
        </div>
      )}

      {/* ── Último resultado ── */}
      {report && !preview && <ReportPanel report={report} />}
    </div>
  );
}

/** " · dividida: Consultoria R$ 1.490,00 + …" — vazio quando o boleto é de um serviço só. */
type SplitAction = { clientName: string; description: string; amountCents: number; servico?: string; items?: { label: string; amountCents: number }[] };
function splitText(a: Pick<SplitAction, "items">): string {
  return a.items?.length ? ` · dividida: ${a.items.map((i) => `${i.label} ${brl(i.amountCents)}`).join(" + ")}` : "";
}

function ReportPanel({ report }: { report: any }) {
  const f = report.financeiro;
  return (
    <div className="bg-emerald-500/5 border border-emerald-500/30 rounded-xl p-4 text-sm space-y-3">
      <p className="font-medium text-emerald-200">
        Último sync · {new Date(report.ranAt).toLocaleString("pt-BR")} · {report.trigger === "cron" ? "automático" : "manual"}
      </p>
      <p className="text-slate-300">
        Clientes: {report.clientes?.linked ?? 0} vinculados · {report.clientes?.docsFilled ?? 0} CNPJs preenchidos ·{" "}
        {report.clientes?.conflicts ?? 0} conflitos
      </p>
      {f ? (
        <p className="text-slate-300">
          Financeiro: {f.criadas} criadas · {f.vinculadas} ligadas · {f.baixadas} baixas · {f.canceladas} canceladas ·{" "}
          {f.atualizadas} ajustadas · {f.divididas ?? 0} ligadas a serviço · {f.notas} NFS-e · {f.jaIguais} já iguais
        </p>
      ) : (
        report.financeiroAviso && <p className="text-amber-300">{report.financeiroAviso}</p>
      )}
      <List title={`Erros (${f?.erros?.length ?? 0})`} tone="amber" open items={f?.erros ?? []} />
      <List
        title={`Revisar à mão (${report.revisar?.length ?? 0})`}
        tone="amber"
        items={(report.revisar ?? []).map((r: any) => `${r.cliente ? `${r.cliente}: ` : ""}${r.motivo}`)}
      />
      <List
        title={`Contas de contatos não vinculados (${report.semCliente?.length ?? 0})`}
        tone="amber"
        items={(report.semCliente ?? []).map((s: any) => `${s.nome} · ${s.contas} conta(s) · ${brl(s.totalCents)}`)}
      />
      <List
        title={`Conflitos de cadastro (${report.conflitos?.length ?? 0})`}
        tone="amber"
        items={(report.conflitos ?? []).map((c: any) => `${CONFLICT_LABEL[c.tipo] ?? c.tipo} · ${c.doc}: ${c.nomes.join(" / ")}`)}
      />
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-slate-400">{label}</span>
      <span className="text-slate-200 text-right">{value}</span>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: "emerald" | "amber" | "slate" }) {
  const toneCls =
    tone === "emerald" ? "text-emerald-300" : tone === "amber" ? "text-amber-300" : "text-slate-300";
  return (
    <div className="flex items-center justify-between bg-black/20 rounded-lg px-3 py-2">
      <span className="text-slate-400 text-[12px]">{label}</span>
      <span className={`font-semibold ${toneCls}`}>{value}</span>
    </div>
  );
}

function List({ title, items, tone = "slate", open = false }: { title: string; items: string[]; tone?: "slate" | "amber"; open?: boolean }) {
  if (!items || items.length === 0) return null;
  const shown = items.slice(0, 100);
  return (
    <details open={open} className="bg-black/20 rounded-lg px-3 py-2">
      <summary className={`cursor-pointer text-[12px] font-medium ${tone === "amber" ? "text-amber-300" : "text-slate-300"}`}>
        {title}
      </summary>
      <ul className="mt-2 space-y-1 text-slate-400 text-[12px]">
        {shown.map((it, i) => (
          <li key={i}>• {it || "(sem nome)"}</li>
        ))}
        {items.length > shown.length && <li className="text-slate-500">… e mais {items.length - shown.length}</li>}
      </ul>
    </details>
  );
}

function CheckList({
  title,
  items,
  selected,
  onToggle,
}: {
  title: string;
  items: { id: string; label: string }[];
  selected: Set<string>;
  onToggle: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <details className="bg-black/20 rounded-lg px-3 py-2">
      <summary className="cursor-pointer text-slate-300 text-[12px] font-medium">
        {title} {selected.size > 0 && <span className="text-emerald-300">· {selected.size} marcado(s)</span>}
      </summary>
      <ul className="mt-2 space-y-1 text-slate-400 text-[12px] max-h-72 overflow-auto">
        {items.map((it) => (
          <li key={it.id}>
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" checked={selected.has(it.id)} onChange={() => onToggle(it.id)} className="mt-0.5" />
              <span>{it.label}</span>
            </label>
          </li>
        ))}
      </ul>
    </details>
  );
}
