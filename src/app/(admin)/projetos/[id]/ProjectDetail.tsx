"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ExternalLink, Trash2, RefreshCw, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, Pencil, Plus, Link2, X, Check, Lock, Eye, EyeOff, RotateCcw, Clock, MessageSquare, ArrowUp, Flag, Megaphone, BarChart3, ListChecks, Paperclip, LifeBuoy, History, FileText, Settings, Pin } from "lucide-react";
import { ProjectStatus } from "@/generated/prisma";
import { formatBrazilDateTime, formatBrazilDate, toDateInputValue, fromDateInputValue } from "@/lib/datetime";
import IncidentReporter from "./IncidentReporter";
import VisibilityControl from "@/components/VisibilityControl";
import ProjectServiceSelector from "./ProjectServiceSelector";
import ProjectServicesEditor from "./ProjectServicesEditor";
import ProjectVigencia, { type ContractOpt } from "./ProjectVigencia";
import { checkProgress, DetalhamentoButton, DetalhamentoEditor, DetalhamentoModal } from "./ProjectDetalhamento";
import ProjectSectionNav, { type NavSection } from "./ProjectSectionNav";
import { DEFAULT_SEGMENTS, SEGMENT_MAX, segmentLabel } from "@/lib/project-segments";
import ProjectInbox from "./ProjectInbox";
import ProjectMateriais from "./ProjectMateriais";
import { ApprovalCard, TaskApprovalBar, TaskAdjustments, type TaskApproval } from "./ProjectApproval";
import ClickupAttachments from "./ClickupAttachments";
import TaskDriveImport from "./TaskDriveImport";
import AttachmentsPanel from "@/components/attachments/AttachmentsPanel";
import TaskImageGen from "./TaskImageGen";
import TaskClientReportFields from "./TaskClientReportFields";
import TaskTimeline, { type TimelineAdjustment } from "./TaskTimeline";
import { uploadFile, type StoredFile } from "@/components/attachments/upload";
import SaveToLibraryButton from "@/components/attachments/SaveToLibraryButton";
import { ATTACH_STATUSES, type AttachStatus } from "@/lib/checklist";
import { DescricaoEditor } from "@/components/DescricaoRich";
import { RichMessageBody } from "@/components/RichMessageBody";
import { FormatToolbar, formatKeyDown } from "@/components/FormatToolbar";
import { CLAUDE_ASSIGNEE, CLAUDE_LABEL } from "@/lib/project-ai";
import { normalizeTags, sameTag, tagTone, TAG_MAX } from "@/lib/task-tags";
import { effectiveFlowStatus, colorCls, DEFAULT_FLOW, type Flow } from "@/lib/task-flow-shared";
import { taskCode } from "@/lib/drive-match";
import DriveArtes from "./DriveArtes";
import LeadPicker from "../LeadPicker";
import { resolveLead } from "@/lib/project-lead-shared";

type Project = {
  id:                  string;
  name:                string;
  description:         string | null;
  type:                string | null;
  clickupListId:       string | null;
  visibility:          string;
  status:              ProjectStatus;
  startDate:           Date | string | null;
  dueDate:             Date | string | null;
  deliveredAt:         Date | string | null;
  taskCount:           number;
  taskCompleted:       number;
  taskOverdue:         number;
  taskNoDueDate:       number;
  lastSyncedAt:        Date | string | null;
  clientExpectedAt:    Date | string | null;
  clientLastContactAt: Date | string | null;
  approvalGroupJid:     string | null;
  approvalGroupName:    string | null;
  approvalReminderDays: number;
  approvalMaxReminders: number;
  setor:               { id: string; name: string };
  clientCompany:       { id: string; name: string } | null;
  members:             { user: { id: string; name: string; email: string } }[];
  leadUser:            { id: string; name: string } | null;
};


const ACTIVITY_META: Record<string, { icon: string; text: string; color: string }> = {
  TASK_CREATED:    { icon: "✨", text: "Criada:",            color: "text-cyan-300"    },
  TASK_UPDATED:    { icon: "📝", text: "Atualizada:",        color: "text-amber-300"   },
  TASK_COMPLETED:  { icon: "✅", text: "Concluída:",         color: "text-emerald-300" },
  CLIENT_FOLLOWUP: { icon: "📨", text: "Cobrança ao cliente", color: "text-fuchsia-300" },
  APPROVAL_STALE:  { icon: "⏳", text: "Aprovação travada:", color: "text-orange-300"  },
  INCIDENT:        { icon: "⚠️", text: "Incidente:",          color: "text-red-400"     },
  PROJECT_DELIVERED: { icon: "🏁", text: "Projeto:",          color: "text-emerald-300" },
};

// Ordem sequencial pra navegação com setas

type Activity = {
  id:          string;
  type:        string;     // TASK_CREATED | TASK_UPDATED | TASK_COMPLETED | CLIENT_FOLLOWUP
  taskName:    string;
  taskId:      string;
  description: string | null;
  authorName:  string | null;
  createdAt:   Date | string;
};

type OpenTask = {
  id:         string;
  taskId:     string;       // ID no ClickUp (pra deep-link)
  name:       string;
  statusName: string | null;
  dueDate:    number | null; // epoch ms
};

type ChecklistItem = { text: string; done: boolean; doneAt: string | null };
type InternalTask = {
  id:           string;
  title:        string;
  description:  string | null;
  stage:        string | null; // etapa/fase (rótulo)
  tags:         string[]; // etiquetas livres (Reels, Carrossel…)
  dependsOnIds: string[]; // tarefas do projeto que precisam estar concluídas antes (só aviso)
  projectServiceId: string | null; // serviço da sequência ao qual pertence
  checklist:    ChecklistItem[]; // sub-passos
  // Atualizações datadas (vis:false = interno). attachments/links opcionais são
  // anexos "presos" ao comentário — resolvem o problema de rastrear "essa imagem
  // veio nesta alteração pedida pelo cliente" em vez de aparecerem soltas na
  // aba de arquivos gerais.
  comments:     {
    text: string;
    at: string;
    by?: "client";
    vis?: boolean;
    hl?: boolean;
    cid?: string; // id do comentário no ClickUp
    ed?: string;  // editado em (ISO)
    attachments?: { id: string; fileName: string; mimeType: string; size?: number }[];
    links?: { url: string; title?: string }[];
  }[];
  done:         boolean;
  priority:     string;
  startDate:    string | null; // ISO — início
  dueDate:      string | null; // ISO — fim/prazo
  originalDueDate?: string | null; // ISO — prazo antes de mudar por ajuste do cliente / à mão
  createdAt:    string; // ISO — abertura
  updatedAt:    string; // ISO — última atualização
  clickupTaskId: string | null; // vínculo ClickUp (se importada)
  parentClickupTaskId: string | null; // tarefa-mãe no ClickUp (null = primeiro nível)
  subtarefasTotal: number; // quantas subtarefas ela tem no ClickUp (0 = não é mãe)
  status:       string;  // NOVA | EM_PRODUCAO | AGUARDANDO_CLIENTE | APROVADO
  flowStatus:   string | null; // passo do fluxo personalizado da etapa (null = 1º da fase)
  awaitingClient: boolean; // derivado do status
  visibleToClient: boolean; // aparece pro cliente no painel
  ignored:      boolean; // veio do ClickUp mas foi descartada — fora da fila
  assigneeId:   string | null;
  assigneeName: string | null;
  approval:     TaskApproval | null; // rodada de aprovação por link (null = nunca enviada)
  materials: { id: string; kind: string; title: string; url: string | null }[]; // links/anexos da tarefa
  clientSummary: string | null;     // resumo em linguagem simples (relatório do cliente)
  estimatedMinutes: number | null;  // tempo estimado desta tarefa (null = padrão)
  defaultMinutes: number | null;    // padrão pelo tipo de trabalho (etiqueta/serviço)
};

// Tarefa que pode ser escolhida como dependência (mesmo projeto).
type DepOption = { id: string; title: string; done: boolean; etapa: string };

type Chamado = {
  id:           string;
  title:        string;
  status:       string;
  priority:     string;
  dueDate:      string | null; // ISO
  assigneeName: string | null;
  etapaId?:     string | null;
};

const PRIORITY_PILL: Record<string, { label: string; cls: string }> = {
  LOW:    { label: "🟢 Baixa",   cls: "text-emerald-300" },
  MEDIUM: { label: "🟡 Média",   cls: "text-amber-300"   },
  HIGH:   { label: "🟠 Alta",    cls: "text-orange-300"  },
  URGENT: { label: "🔴 Urgente", cls: "text-red-300"     },
};

// Cores das etapas — cada uma ganha a linha inteira tingida, pra separar os
// blocos de relance. Cicla quando passa de 6 etapas.
const STAGE_TONES = [
  { bg: "bg-indigo-500/10",  border: "border-l-indigo-500",  text: "text-indigo-200",  bar: "bg-indigo-500"  },
  { bg: "bg-cyan-500/10",    border: "border-l-cyan-500",    text: "text-cyan-200",    bar: "bg-cyan-500"    },
  { bg: "bg-fuchsia-500/10", border: "border-l-fuchsia-500", text: "text-fuchsia-200", bar: "bg-fuchsia-500" },
  { bg: "bg-amber-500/10",   border: "border-l-amber-500",   text: "text-amber-200",   bar: "bg-amber-500"   },
  { bg: "bg-emerald-500/10", border: "border-l-emerald-500", text: "text-emerald-200", bar: "bg-emerald-500" },
  { bg: "bg-rose-500/10",    border: "border-l-rose-500",    text: "text-rose-200",    bar: "bg-rose-500"    },
];

// Status da tarefa interna — fonte única do andamento (deriva concluída e
// aguardando-cliente no backend).
const TASK_STATUS: { id: string; label: string; badge: string; dot: string }[] = [
  { id: "NOVA",               label: "Nova",               badge: "bg-slate-500/15 text-slate-300 border-slate-500/30",     dot: "bg-slate-400"   },
  { id: "EM_PRODUCAO",        label: "Em produção",        badge: "bg-blue-500/15 text-blue-300 border-blue-500/30",        dot: "bg-blue-400"    },
  { id: "AGUARDANDO_CLIENTE", label: "Aguardando cliente", badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",     dot: "bg-amber-400"   },
  { id: "APROVADO",           label: "Aprovado",           badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30", dot: "bg-emerald-400" },
];
const statusOf = (id: string) => TASK_STATUS.find((s) => s.id === id) ?? TASK_STATUS[0];

// Status de aprovação de arte/anexo dentro de um comentário. IDs vêm de
// ATTACH_STATUSES (src/lib/checklist.ts) — mantido em sync com o sanitize.
const ATTACH_STATUS_META: Record<AttachStatus, { label: string; cls: string; dot: string }> = {
  nova:       { label: "Nova",        cls: "bg-slate-500/15 text-slate-300 border-slate-500/30",       dot: "bg-slate-400"   },
  aguardando: { label: "Aguardando",  cls: "bg-amber-500/15 text-amber-300 border-amber-500/30",       dot: "bg-amber-400"   },
  alteracao:  { label: "Alteração",   cls: "bg-orange-500/15 text-orange-300 border-orange-500/30",    dot: "bg-orange-400"  },
  aprovada:   { label: "Aprovada",    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30", dot: "bg-emerald-400" },
  reprovada:  { label: "Reprovada",   cls: "bg-red-500/15 text-red-300 border-red-500/30",             dot: "bg-red-400"     },
};

// Imagem com pedido de alteração / reprovada sai do bloco "Para aprovar" e
// fica só no andamento, marcada, com o pedido em cima — pra ninguém aprovar a
// versão velha por engano depois do ajuste.
const isRejected = (s?: string) => s === "alteracao" || s === "reprovada";
const fileCollator = new Intl.Collator("pt-BR", { numeric: true, sensitivity: "base" });

type TaskEvent = {
  id: string;
  type: string;
  fromText: string | null;
  toText: string | null;
  authorName: string | null;
  byClient: boolean;
  createdAt: string;
};

const fmtDia = (iso: string | null) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "";

// Frase de cada ação no feed. null = não mostra (ex.: comentário do cliente,
// que já aparece como card próprio).
function describeEvent(e: TaskEvent): { icon: string; text: string; dot?: string } | null {
  switch (e.type) {
    case "CREATED":
      return { icon: "✨", text: "criou a tarefa" };
    case "STATUS":
      return { icon: "🔄", text: `mudou o status: ${statusOf(e.fromText ?? "").label} → ${statusOf(e.toText ?? "").label}`, dot: statusOf(e.toText ?? "").dot };
    case "FLOW_STATUS": {
      // toText = "Nome|cor" (passo do fluxo personalizado da etapa)
      const [nome, cor] = (e.toText ?? "").split("|");
      return { icon: "🔄", text: e.fromText ? `mudou o status: ${e.fromText} → ${nome}` : `status: ${nome}`, dot: colorCls(cor).dot };
    }
    case "ASSIGNEE":
      return { icon: "👤", text: e.toText ? `atribuiu a ${e.toText}` : "removeu o responsável" };
    case "DUE":
      if (!e.toText) return { icon: "📅", text: "removeu o prazo" };
      return { icon: "📅", text: e.fromText ? `mudou o prazo: ${fmtDia(e.fromText)} → ${fmtDia(e.toText)}` : `definiu o prazo pra ${fmtDia(e.toText)}` };
    case "DUE_ADJUST": {
      const [novo, itens, dias] = (e.toText ?? "").split("|");
      return { icon: "📅", text: `prazo recalculado por ajuste do cliente: ${fmtDia(e.fromText)} → ${fmtDia(novo)} (${itens} × ${dias} dias úteis)`, dot: "bg-violet-400" };
    }
    case "ITEM_APPROVED":
    case "ITEM_UNAPPROVED": {
      const [label] = (e.toText ?? "").split("|");
      return e.type === "ITEM_APPROVED"
        ? { icon: "✓", text: `aprovou ${label} no link`, dot: "bg-emerald-400" }
        : { icon: "↺", text: `desfez a aprovação de ${label}` };
    }
    case "FILE":
      return { icon: "📎", text: `anexou ${e.toText ?? "arquivo"}` };
    case "FILE_REMOVED":
      return { icon: "🗑", text: `excluiu ${e.toText ?? "arquivo"}` };
    case "ATTACH_STATUS": {
      const [st, ...nome] = (e.toText ?? "").split("|");
      const meta = ATTACH_STATUS_META[st as AttachStatus] ?? ATTACH_STATUS_META.nova;
      return { icon: "🎨", text: `marcou ${nome.join("|") || "a arte"} como ${meta.label}`, dot: meta.dot };
    }
    case "ATTACH_NOTE":
      return { icon: "✎", text: `descreveu ${e.fromText ?? "a arte"}: “${e.toText ?? ""}”` };
    case "APPROVAL_SENT":
      return { icon: "📣", text: `enviou pra aprovação do cliente (${e.toText ?? ""})`, dot: "bg-amber-400" };
    case "APPROVAL_VIEWED":
      return { icon: "👀", text: `o cliente abriu o link de aprovação (${e.toText ?? ""})` };
    case "CLICKUP_IMPORT":
      return { icon: "📥", text: `trouxe do ClickUp: ${e.toText ?? ""}` };
    case "DRIVE_IMPORT":
      return { icon: "📁", text: `trouxe do Drive: ${e.toText ?? ""}` };
    case "APPROVAL_REVISIT":
      return { icon: "👀", text: `o cliente voltou ao link de aprovação (${e.toText ?? ""})` };
    case "APPROVAL_NUDGE":
      return { icon: "⏰", text: e.toText ?? "lembrete de aprovação no grupo" };
    case "COMMENT":
      return null;
    default:
      return { icon: "•", text: e.type.toLowerCase() };
  }
}

const TICKET_STATUS_LABEL: Record<string, string> = {
  OPEN: "Aberto", IN_PROGRESS: "Em andamento", RESOLVED: "Resolvido", CLOSED: "Fechado",
};

const NAV_SECTIONS: NavSection[] = [
  { id: "sec-topo",      label: "Topo",              icon: ArrowUp },
  { id: "sec-vigencia",  label: "Vigência",          icon: Flag },
  { id: "sec-aprovacao", label: "Aprovação",         icon: Megaphone },
  { id: "sec-progresso", label: "Progresso ClickUp", icon: BarChart3 },
  { id: "sec-tarefas",   label: "Tarefas",           icon: ListChecks },
  { id: "sec-materiais", label: "Materiais",         icon: Paperclip },
  { id: "sec-chamados",  label: "Chamados",          icon: LifeBuoy },
  { id: "sec-historico", label: "Histórico",         icon: History },
];

export default function ProjectDetail({
  project, availableUsers, companyUsers, companySetores, companySegments, companyTags, accessUserIds, activities, clientCompanies, openTasks, internalTasks, chamados,
  catalogServices, serviceSteps, currentServiceId, materials, publicToken, contracts, companyFlows = [],
}: {
  project: Project;
  companyFlows?: { id: string; name: string }[];
  availableUsers: { id: string; name: string }[];
  companyUsers: { id: string; name: string }[];
  companySetores: { id: string; name: string }[];
  companySegments: string[];
  companyTags: string[];
  accessUserIds: string[];
  activities: Activity[];
  clientCompanies: { id: string; name: string }[];
  openTasks: OpenTask[];
  internalTasks: InternalTask[];
  chamados: Chamado[];
  catalogServices: { id: string; name: string }[];
  serviceSteps: { id: string; name: string; order: number; taskCount: number; doneCount: number; visibleToClient: boolean; clickupTaskId?: string | null; completedAt?: string | null; flow?: Flow | null; taskFlowId?: string | null; driveFolderName?: string | null }[];
  currentServiceId: string | null;
  materials: { id: string; kind: string; taskId: string | null; stage: string | null; title: string; docHtml: string | null; url: string | null; ata: string | null; featured: boolean; visibleToClient: boolean }[];
  publicToken: string | null;
  contracts: ContractOpt[];
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [detCfgOpen, setDetCfgOpen] = useState(false);
  const [detOpen, setDetOpen] = useState(false);
  // Colapsáveis do rodapé — reduzem a percepção de "muita coisa" na página.
  // Chamados abre por padrão só quando tem pouca coisa; histórico começa fechado.
  const [chamadosOpen, setChamadosOpen] = useState(false);
  const [historicoOpen, setHistoricoOpen] = useState(false);

  // ClickUp: quais tarefas já foram importadas como interna (pra não duplicar).
  const importedClickupIds = new Set(internalTasks.map((t) => t.clickupTaskId).filter((x): x is string => !!x));
  const [importing, setImporting] = useState<string | null>(null);
  async function importFromClickup(taskId: string) {
    setImporting(taskId);
    await fetch(`/api/projetos/${project.id}/tasks/import-clickup`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ taskId }),
    }).catch(() => {});
    setImporting(null);
    router.refresh();
  }

  // Importação em massa do ClickUp — seleciona várias tarefas abertas e importa.
  const importableIds = openTasks.map((t) => t.taskId).filter((tid) => !importedClickupIds.has(tid));
  const [importSel, setImportSel] = useState<Set<string>>(new Set());
  const [bulkImporting, setBulkImporting] = useState(false);
  function toggleImportSel(taskId: string) {
    setImportSel((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId); else next.add(taskId);
      return next;
    });
  }
  async function importBulk() {
    if (importSel.size === 0) return;
    setBulkImporting(true);
    await fetch(`/api/projetos/${project.id}/tasks/import-clickup`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ taskIds: Array.from(importSel) }),
    }).catch(() => {});
    setBulkImporting(false);
    setImportSel(new Set());
    router.refresh();
  }

  const [form, setForm] = useState({
    name:        project.name,
    description: project.description ?? "",
    dueDate:     project.dueDate     ? new Date(project.dueDate).toISOString().slice(0, 10) : "",
    startDate:   project.startDate   ? new Date(project.startDate).toISOString().slice(0, 10) : "",
  });
  const [memberIds, setMemberIds] = useState(project.members.map((m) => m.user.id));
  // Resumo do detalhamento recolhido na Configuração: progresso + 1ª linha com texto.
  const detProgress = checkProgress(form.description);
  const detResumo = form.description.split("\n")
    .map((l) => l.trim().replace(/^(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)/, "").replace(/\*\*|__/g, "").trim())
    .find((l) => l && !/^[=\-_*]{3,}$/.test(l)) ?? "";

  // `over` leva o valor recém-digitado quando o state ainda não atualizou (ex.: marcar item do checklist).
  async function save(over?: Partial<typeof form>) {
    setSaving(true);
    await fetch(`/api/projetos/${project.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ ...form, ...over, memberIds }),
    });
    setSaving(false);
    router.refresh();
  }


  // Excluir fica no fim da Configuração, em dois passos (botão → confirmação na própria caixa).
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  async function deleteProject() {
    setDeleting(true);
    const res = await fetch(`/api/projetos/${project.id}`, { method: "DELETE" });
    if (!res.ok) { setDeleting(false); alert("Não foi possível excluir o projeto."); return; }
    router.push("/projetos");
  }

  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  async function syncNow() {
    setSaving(true);
    setSyncMsg(null);
    try {
      const res  = await fetch(`/api/projetos/${project.id}/sync`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setSyncMsg(`❌ ${data.error ?? "Erro ao sincronizar"}`);
      } else {
        const a = data.activities ?? {};
        const summary = [
          `${data.tasksFound} tarefas encontradas`,
          a.created   ? `${a.created} criadas`     : null,
          a.updated   ? `${a.updated} atualizadas` : null,
          a.completed ? `${a.completed} concluídas`: null,
        ].filter(Boolean).join(" · ");
        setSyncMsg(`✓ ${summary}`);
        router.refresh();
      }
    } catch (err: any) {
      setSyncMsg(`❌ ${err?.message ?? "Erro de rede"}`);
    } finally {
      setSaving(false);
      setTimeout(() => setSyncMsg(null), 6000);
    }
  }

  const progress = project.taskCount > 0 ? Math.round((project.taskCompleted / project.taskCount) * 100) : 0;
  const dueDate = project.dueDate ? new Date(project.dueDate) : null;
  const isOverdue = dueDate && dueDate < new Date() && project.status !== "ENTREGUE";

  const lead = resolveLead(project);

  function toggleMember(uid: string) {
    setMemberIds((prev) => prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]);
  }

  return (
    <div className="p-6 lg:pr-20 max-w-5xl lg:max-w-[calc(64rem+3.5rem)] mx-auto">
      <Link href="/projetos" className="inline-flex items-center gap-2 text-slate-400 hover:text-white text-sm mb-4">
        <ArrowLeft className="w-4 h-4" /> Voltar pra projetos
      </Link>

      {/* Header */}
      <div id="sec-topo" className="flex items-start gap-4 mb-5 scroll-mt-4">
        <div className="flex-1 min-w-0">
          <input
            value={form.name}
            onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
            onBlur={() => save()}
            className="text-white font-bold text-xl bg-transparent border-0 focus:outline-none focus:bg-[#0a0f1a] rounded px-1 -mx-1 w-full"
          />
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <LeadPicker projectId={project.id} lead={lead} users={companyUsers} />
            <span className="text-slate-700">·</span>
            <span className="text-slate-500 text-xs">{project.setor.name}</span>
            {project.clientCompany && <>
              <span className="text-slate-700">·</span>
              <span className="text-slate-500 text-xs">🏢 {project.clientCompany.name}</span>
            </>}
            {project.type && <>
              <span className="text-slate-700">·</span>
              <span className="text-slate-500 text-xs">{segmentLabel(project.type)}</span>
            </>}
          </div>
        </div>
        {/* Detalhamento (o que foi vendido e o que fazer) em destaque + configuração */}
        <div className="flex items-center gap-2 flex-none">
          <DetalhamentoButton text={form.description} onOpen={() => setDetOpen(true)} />
          <button onClick={() => setConfigOpen(true)} className="text-sm px-3 py-1.5 rounded-lg border border-[#1e2d45] text-slate-300 hover:text-white flex items-center gap-1.5 transition-colors">
            <Settings className="w-4 h-4" /> <span className="hidden sm:inline">Configurar</span>
          </button>
        </div>
      </div>

      {/* Detalhamento em modal grande (≈75% da tela) */}
      <DetalhamentoModal
        open={detOpen}
        onClose={() => setDetOpen(false)}
        title={project.name}
        value={form.description}
        onChange={(v) => setForm((p) => ({ ...p, description: v }))}
        onSave={(v) => save({ description: v })}
      />

      {/* Trilho de ícones à direita: pula entre as seções */}
      <ProjectSectionNav
        sections={NAV_SECTIONS}
        extra={
          <button type="button" title="Detalhamento" aria-label="Detalhamento" onClick={() => setDetOpen(true)}
            className="p-2 rounded-xl text-indigo-300 hover:text-white hover:bg-indigo-500/20">
            <FileText className="w-4 h-4" />
          </button>
        }
      />

      <div>
        {/* Coluna principal — full width; toda a config foi pro modal (botão abaixo) */}
        <div className="space-y-5">
          {/* Vigência (Ativo · Pausado · Encerrado) — vem dos contratos ligados */}
          <div id="sec-vigencia" className="scroll-mt-4">
          <ProjectVigencia
            projectId={project.id}
            status={project.status}
            deliveredAt={project.deliveredAt}
            hasClient={!!project.clientCompany}
            contracts={contracts}
          />
          </div>
          {project.status === "AGUARDANDO_CLIENTE" && <FollowupBlock project={project} />}

          {/* Aprovação de peças pelo cliente (link + grupo do WhatsApp) */}
          <div id="sec-aprovacao" className="scroll-mt-4 empty:hidden">
          <ApprovalCard
            project={project}
            tasks={internalTasks.filter((t) => !t.ignored).map((t) => ({ id: t.id, title: t.title, status: t.status, dueDate: t.dueDate, approval: t.approval }))}
          />
          </div>

          {/* Progresso ClickUp — só quando há lista vinculada */}
          {project.clickupListId && (
          <div id="sec-progresso" className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5 scroll-mt-4">
            <div className="flex items-center justify-between mb-3">
              <div>
                <span className="text-white text-sm font-semibold">Progresso (ClickUp)</span>
                <p className="text-slate-500 text-xs mt-0.5">
                  {project.lastSyncedAt
                    ? `Última sync: ${formatBrazilDateTime(project.lastSyncedAt)}`
                    : "Aguardando primeira sincronização"}
                </p>
              </div>
              <button
                onClick={syncNow}
                disabled={saving}
                className="text-xs px-2.5 py-1 rounded bg-[#080b12] hover:bg-[#161f30] border border-[#1e2d45] text-slate-300 flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${saving ? "animate-spin" : ""}`} /> Sync
              </button>
            </div>
            {syncMsg && (
              <div className={`text-[11px] mb-2 px-2 py-1 rounded border ${
                syncMsg.startsWith("✓")
                  ? "text-emerald-300 bg-emerald-500/10 border-emerald-500/30"
                  : "text-red-300 bg-red-500/10 border-red-500/30"
              }`}>
                {syncMsg}
              </div>
            )}
            {project.taskCount > 0 ? (
              <>
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="text-slate-400">{project.taskCompleted} de {project.taskCount} tarefas</span>
                  <span className="text-white font-semibold">{progress}%</span>
                </div>
                <div className="h-2 bg-[#080b12] rounded-full overflow-hidden mb-2">
                  <div
                    className={`h-full ${progress === 100 ? "bg-emerald-500" : "bg-indigo-500"}`}
                    style={{ width: `${progress}%` }}
                  />
                </div>
                {project.taskOverdue > 0 && (
                  <div className="text-red-400 text-xs">⚠ {project.taskOverdue} tarefas atrasadas</div>
                )}
                {project.taskNoDueDate > 0 && (
                  <div className="text-amber-400 text-xs mt-1">
                    ⚠ {project.taskNoDueDate} tarefas sem prazo no ClickUp · -3 pts/dia por membro do projeto
                  </div>
                )}

                {/* Lista de importação manual removida: o espelho automático do
                    ClickUp + a Caixa de entrada abaixo já trazem tudo. */}
              </>
            ) : (
              <p className="text-slate-600 text-xs">Sem dados ainda. Clique em Sync.</p>
            )}
            <a
              href={`https://app.clickup.com/${project.clickupListId}/v/li/${project.clickupListId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 text-xs mt-3"
            >
              Abrir no ClickUp <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          )}

          {/* KPIs do projeto */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl px-4 py-3">
              <div className="text-2xl font-bold text-indigo-300 tabular-nums leading-none">{serviceSteps.length}</div>
              <div className="text-[11px] text-slate-500 mt-1.5">Serviços</div>
            </div>
            <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl px-4 py-3">
              <div className="text-2xl font-bold text-white tabular-nums leading-none">{internalTasks.filter((t) => !t.ignored).length}</div>
              <div className="text-[11px] text-slate-500 mt-1.5">Tarefas</div>
            </div>
            <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl px-4 py-3">
              <div className="text-2xl font-bold text-amber-300 tabular-nums leading-none">{internalTasks.filter((t) => !t.done && !t.ignored).length}</div>
              <div className="text-[11px] text-slate-500 mt-1.5">Em andamento</div>
            </div>
            <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl px-4 py-3">
              <div className="text-2xl font-bold text-emerald-300 tabular-nums leading-none">{internalTasks.filter((t) => t.visibleToClient && !t.ignored).length}</div>
              <div className="text-[11px] text-slate-500 mt-1.5">Visíveis ao cliente</div>
            </div>
          </div>

          {/* Tarefas do projeto (LeadHub + ClickUp) — a Caixa de entrada virou
              a aba "A organizar" lá dentro, pra não repetir as mesmas tarefas. */}
          <div id="sec-tarefas" className="scroll-mt-4">
          <ProjectTasksCard
            projectId={project.id}
            availableUsers={availableUsers}
            internalTasks={internalTasks}
            companyTags={companyTags}
            companyFlows={companyFlows}
            hasClickup={!!project.clickupListId}
            serviceSteps={serviceSteps}
            clientId={project.clientCompany?.id ?? null}
            clientName={project.clientCompany?.name ?? project.name}
            hasApprovalGroup={!!project.approvalGroupJid}
            chamados={chamados}
          />
          </div>

          {/* Materiais, anexos, links & link do cliente */}
          <div id="sec-materiais" className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5 space-y-4 scroll-mt-4">
            <h3 className="text-white font-semibold text-sm flex items-center gap-2">📎 Materiais, anexos &amp; link do cliente</h3>
            <ProjectMateriais
              projectId={project.id}
              tasks={internalTasks.map((t) => ({ id: t.id, title: t.title }))}
              materials={materials}
              publicToken={publicToken}
            />
          </div>

          {/* Chamados agrupados no projeto — colapsável, começa fechado */}
          {chamados.length > 0 && (
            <div id="sec-chamados" className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl overflow-hidden scroll-mt-4">
              <button
                onClick={() => setChamadosOpen((v) => !v)}
                className="w-full flex items-center justify-between gap-2 px-5 py-3.5 hover:bg-[#080b12] transition-colors text-left"
                aria-expanded={chamadosOpen}
              >
                <h3 className="text-white font-semibold text-sm">🎫 Chamados do projeto ({chamados.length})</h3>
                {chamadosOpen ? <ChevronUp className="w-4 h-4 text-slate-500 flex-none" /> : <ChevronDown className="w-4 h-4 text-slate-500 flex-none" />}
              </button>
              {chamadosOpen && (
              <div className="divide-y divide-[#1e2d45] border-t border-[#1e2d45]">
                {chamados.map((c) => {
                  const due = c.dueDate ? new Date(c.dueDate) : null;
                  const overdue = due && due < new Date() && c.status !== "RESOLVED" && c.status !== "CLOSED";
                  const done = c.status === "RESOLVED" || c.status === "CLOSED";
                  return (
                    <Link
                      key={c.id}
                      href={`/chamados/${c.id}`}
                      className="flex items-start gap-2 px-5 py-2.5 hover:bg-[#080b12] group"
                    >
                      <span className={`w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0 ${
                        done ? "bg-emerald-400" : overdue ? "bg-red-400" : "bg-slate-500"
                      }`} />
                      <div className="min-w-0 flex-1">
                        <span className={`text-xs ${done ? "text-slate-500 line-through" : "text-slate-200 group-hover:text-white"}`}>
                          {c.title}
                        </span>
                        <div className="text-[10px] text-slate-600 mt-0.5">
                          {TICKET_STATUS_LABEL[c.status] ?? c.status}
                          {c.assigneeName && <> · {c.assigneeName}</>}
                        </div>
                      </div>
                      {due && (
                        <span className={`text-[10px] font-medium flex-shrink-0 ${overdue ? "text-red-300" : "text-slate-500"}`}>
                          {formatBrazilDate(due)}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
              )}
            </div>
          )}

          {/* Histórico de tarefas (do ClickUp) — colapsável, começa fechado */}
          <div id="sec-historico" className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl overflow-hidden scroll-mt-4">
            <button
              onClick={() => setHistoricoOpen((v) => !v)}
              className="w-full flex items-center justify-between gap-2 px-5 py-3.5 hover:bg-[#080b12] transition-colors text-left"
              aria-expanded={historicoOpen}
            >
              <div className="min-w-0 flex-1">
                <h3 className="text-white font-semibold text-sm">📋 Histórico de tarefas</h3>
                <p className="text-slate-500 text-xs mt-0.5">
                  {activities.length === 0 ? "Sem movimentações ainda." : `${activities.length} movimentaç${activities.length === 1 ? "ão" : "ões"} detectada${activities.length === 1 ? "" : "s"} do ClickUp.`}
                </p>
              </div>
              {historicoOpen ? <ChevronUp className="w-4 h-4 text-slate-500 flex-none" /> : <ChevronDown className="w-4 h-4 text-slate-500 flex-none" />}
            </button>
            {historicoOpen && (
              <div className="border-t border-[#1e2d45]">
                {activities.length === 0 ? (
                  <div className="p-6 text-center text-slate-500 text-xs">
                    Faça uma sync e edite tarefas no ClickUp — cada movimentação vira pontos de gamificação.
                  </div>
                ) : (
                  <div className="divide-y divide-[#1e2d45] max-h-[420px] overflow-y-auto">
                    {activities.map((a) => {
                      const meta = ACTIVITY_META[a.type] ?? { icon: "📝", text: "Atualizada", color: "text-slate-400" };
                      const isFollowup = a.type === "CLIENT_FOLLOWUP";
                      const isIncident = a.type === "INCIDENT";
                      return (
                        <div key={a.id} className="flex items-start gap-2 px-5 py-2.5 hover:bg-[#080b12]/50">
                          <span className="text-base flex-shrink-0 mt-0.5">{meta.icon}</span>
                          <div className="min-w-0 flex-1">
                            <div className="text-slate-300 text-xs">
                              <span className={`font-medium ${meta.color}`}>{meta.text}</span>
                              {!isFollowup && <> <span className="text-white truncate">{a.taskName}</span></>}
                            </div>
                            {isFollowup && a.description && (
                              <div className="mt-1 text-slate-200 text-xs whitespace-pre-wrap bg-fuchsia-500/5 border border-fuchsia-500/20 rounded px-2 py-1.5">
                                {a.description}
                              </div>
                            )}
                            {isIncident && a.description && (
                              <div className="mt-1 text-red-200 text-xs whitespace-pre-wrap bg-red-500/5 border border-red-500/30 rounded px-2 py-1.5">
                                {a.description}
                              </div>
                            )}
                            <div className="text-slate-600 text-[10px] mt-0.5">
                              {a.authorName && <>{a.authorName} · </>}
                              {formatBrazilDateTime(a.createdAt)}
                            </div>
                          </div>
                          {!isFollowup && !isIncident && a.taskId && (
                            <a
                              href={`https://app.clickup.com/t/${a.taskId}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-600 hover:text-[#7B68EE] flex-shrink-0 mt-0.5"
                              title="Abrir tarefa no ClickUp"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Configuração do projeto — modal (abre pelo botão "⚙ Configurar projeto") */}
        {configOpen && (
          // Centralizado (≈80% da tela). Fecha SÓ no X — clique fora não fecha,
          // pra não perder o que estava sendo editado.
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
            <div
              role="dialog"
              aria-label="Configuração do projeto"
              className="w-full md:w-[80vw] max-w-7xl h-[92vh] md:h-[80vh] flex flex-col bg-[#0b111c] border border-[#1e2d45] rounded-2xl shadow-2xl"
            >
              <div className="flex items-center justify-between px-6 py-4 border-b border-[#1e2d45] flex-none">
                <h3 className="text-white font-semibold text-sm">⚙ Configuração do projeto</h3>
                <button onClick={() => setConfigOpen(false)} className="p-1.5 text-slate-500 hover:text-white" aria-label="Fechar"><X className="w-5 h-5" /></button>
              </div>
              <div className="flex-1 overflow-y-auto p-5">
              {/* Colunas num bloco à parte: direto no contêiner de altura fixa elas transbordam pro lado */}
              <div className="md:columns-2 gap-5 [&>*]:break-inside-avoid [&>*]:mb-5">
          {/* Detalhamento do projeto — escopo vendido + o que fazer (o assistente lê daqui).
              Começa recolhido: o texto é longo e empurrava as configurações pra baixo. */}
          <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5 space-y-2 [column-span:all]">
            <button type="button" onClick={() => setDetCfgOpen((o) => !o)} className="w-full flex items-center gap-3 text-left">
              <div className="min-w-0 flex-1">
                <span className="text-slate-500 text-xs uppercase tracking-wider block">
                  Detalhamento do projeto
                  {detProgress.total > 0 && <span className="ml-2 normal-case tracking-normal text-indigo-300">· {detProgress.feitos}/{detProgress.total} feitos</span>}
                </span>
                <span className="text-slate-600 text-[11px] block truncate">
                  {detCfgOpen
                    ? "O que foi vendido e o que deve ser feito. Aparece no topo do projeto e o assistente consulta daqui."
                    : (detResumo || "Nada escrito ainda — clique pra escrever.")}
                </span>
              </div>
              <span className="text-xs text-slate-400 flex items-center gap-1 flex-none">
                {detCfgOpen ? <>Recolher <ChevronUp className="w-4 h-4" /></> : <>Expandir <ChevronDown className="w-4 h-4" /></>}
              </span>
            </button>
            {detCfgOpen && (
              <DetalhamentoEditor
                value={form.description}
                onChange={(v) => setForm((p) => ({ ...p, description: v }))}
                onSave={(v) => save({ description: v })}
              />
            )}
          </div>

          {/* Datas */}
          <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5 space-y-3">
            <div>
              <label className="text-slate-500 text-xs uppercase tracking-wider block mb-1">Início</label>
              <input
                type="date"
                value={form.startDate}
                onChange={(e) => setForm((p) => ({ ...p, startDate: e.target.value }))}
                onBlur={() => save()}
                className="w-full bg-[#080b12] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="text-slate-500 text-xs uppercase tracking-wider block mb-1">
                Prazo {isOverdue && <span className="text-red-400">(vencido)</span>}
              </label>
              <input
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm((p) => ({ ...p, dueDate: e.target.value }))}
                onBlur={() => save()}
                className={`w-full bg-[#080b12] border rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500 ${
                  isOverdue ? "border-red-500/40" : "border-[#1e2d45]"
                }`}
              />
              {dueDate && project.status !== "ENTREGUE" && (
                <p className="text-slate-600 text-[10px] mt-1">
                  {formatBrazilDate(dueDate)}
                </p>
              )}
            </div>
          </div>

          {/* Responsável (um só, coordena) + equipe */}
          <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5">
            <span className="text-slate-500 text-xs uppercase tracking-wider block mb-2">Responsável</span>
            <LeadPicker projectId={project.id} lead={lead} users={companyUsers} />
            <p className="text-[11px] text-slate-600 mt-1.5 mb-4">Quem puxa e coordena o projeto. Só essa pessoa aparece na lista de projetos; as outras podem ter tarefas normalmente.</p>
            <span className="text-slate-500 text-xs uppercase tracking-wider block mb-3">
              Equipe ({new Set([...memberIds, ...(project.leadUser ? [project.leadUser.id] : [])]).size})
            </span>
            {availableUsers.length === 0 ? (
              <p className="text-slate-600 text-xs">Setor sem usuários cadastrados.</p>
            ) : (
              <div className="space-y-1.5">
                {availableUsers.map((u) => {
                  const isLead = project.leadUser?.id === u.id;
                  const checked = isLead || memberIds.includes(u.id);
                  return (
                    <label key={u.id} className="flex items-center gap-2 cursor-pointer text-sm">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isLead}
                        onChange={() => toggleMember(u.id)}
                        className="w-4 h-4 rounded accent-indigo-500"
                      />
                      <span className={checked ? "text-white" : "text-slate-400"}>{u.name}</span>
                      {isLead && <span className="text-[10px] text-indigo-300">responsável</span>}
                    </label>
                  );
                })}
              </div>
            )}
            <button
              onClick={() => save()}
              disabled={saving}
              className="mt-3 w-full px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-50"
            >
              {saving ? "Salvando..." : "Salvar equipe"}
            </button>
          </div>

          {/* Setor principal — a casa do projeto (equipe + quem vê se Restrito) */}
          <SetorSelector
            projectId={project.id}
            current={project.setor}
            setores={companySetores}
            restricted={(project.visibility ?? "OPEN") === "RESTRICTED"}
            memberCount={project.members.length}
          />

          {/* Segmento — organiza a lista de projetos (padrões + criados pela equipe) */}
          <SegmentoSelector
            projectId={project.id}
            current={project.type}
            used={companySegments}
          />

          {/* Cliente vinculado (editável + criar novo) */}
          <ClientSelector
            projectId={project.id}
            current={project.clientCompany}
            companies={clientCompanies}
          />

          {/* Serviço do catálogo — vincula pra contar como contratado (carro-chefe) */}
          <ProjectServiceSelector
            projectId={project.id}
            currentServiceId={currentServiceId}
            services={catalogServices}
          />

          {/* Serviços em sequência — agrupam as tarefas no Gantt do cliente */}
          <ProjectServicesEditor
            projectId={project.id}
            steps={serviceSteps}
            services={catalogServices}
          />

          {/* Visibilidade: aberto/restrito + pessoas extras */}
          <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5">
            <VisibilityControl
              kind="project"
              id={project.id}
              visibility={project.visibility ?? "OPEN"}
              accessUserIds={accessUserIds}
              users={companyUsers}
            />
          </div>

          {/* List ID do ClickUp (editável) */}
          <ClickupListIdEditor
            projectId={project.id}
            current={project.clickupListId}
          />

          {/* Registrar incidente (admin penaliza membro do projeto) */}
          <IncidentReporter
            projectId={project.id}
            members={project.members.map((m) => ({ id: m.user.id, name: m.user.name }))}
          />

          {/* Zona de perigo — no fim de tudo pra não ser clicada sem querer */}
          <div className="border border-red-500/30 bg-red-500/5 rounded-xl p-5 [column-span:all]">
            <span className="text-red-300 text-xs uppercase tracking-wider block">Excluir projeto</span>
            <p className="text-slate-500 text-[11px] mt-1">Apaga o projeto do GoHub e reverte os pontos atrelados a ele. Não dá pra desfazer.</p>
            {!confirmDelete ? (
              <button
                onClick={() => setConfirmDelete(true)}
                className="mt-3 px-3 py-1.5 rounded-lg border border-red-500/40 text-red-300 hover:bg-red-500/10 text-xs flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> Excluir projeto
              </button>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-xs text-red-200">Excluir &quot;{project.name}&quot; de vez?</span>
                <button
                  onClick={deleteProject}
                  disabled={deleting}
                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium disabled:opacity-50"
                >
                  {deleting ? "Excluindo..." : "Sim, excluir"}
                </button>
                <button onClick={() => setConfirmDelete(false)} disabled={deleting} className="px-3 py-1.5 text-slate-400 hover:text-white text-xs">
                  Cancelar
                </button>
              </div>
            )}
          </div>
              </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Bloco que aparece quando projeto está em AGUARDANDO_CLIENTE.
 * Mostra última cobrança, próxima previsão de retorno, e form pra registrar
 * uma nova cobrança (gera ProjectActivity tipo CLIENT_FOLLOWUP).
 */
function FollowupBlock({ project }: { project: Project }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [expectedAt, setExpectedAt] = useState(
    project.clientExpectedAt ? new Date(project.clientExpectedAt).toISOString().slice(0, 10) : ""
  );
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (!text.trim()) return;
    setSaving(true);
    await fetch(`/api/projetos/${project.id}/followup`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ description: text, expectedAt: expectedAt || null }),
    });
    setSaving(false);
    setText("");
    setOpen(false);
    router.refresh();
  }

  const lastContact   = project.clientLastContactAt ? new Date(project.clientLastContactAt) : null;
  const expectedDate  = project.clientExpectedAt    ? new Date(project.clientExpectedAt)    : null;
  const isExpectedOverdue = expectedDate && expectedDate < new Date();

  return (
    <div className="mt-3 bg-cyan-500/5 border border-cyan-500/30 rounded-lg p-3 space-y-2">
      <div className="flex items-start gap-2">
        <span className="text-base">⏸</span>
        <div className="flex-1 text-cyan-200 text-xs leading-relaxed">
          <strong>Aguardando retorno do cliente.</strong>{" "}
          Tarefas atrasadas e sem prazo no ClickUp <strong>continuam penalizando</strong> —
          atualize o status / cobre o cliente.
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
        <div className="bg-[#080b12] border border-[#1e2d45] rounded px-2 py-1.5">
          <span className="text-slate-500 block">Última cobrança</span>
          <span className="text-white">
            {lastContact ? formatBrazilDateTime(lastContact) : "— nenhuma ainda"}
          </span>
        </div>
        <div className={`border rounded px-2 py-1.5 ${
          isExpectedOverdue ? "bg-red-500/5 border-red-500/30" : "bg-[#080b12] border-[#1e2d45]"
        }`}>
          <span className="text-slate-500 block">Próxima previsão</span>
          <span className={isExpectedOverdue ? "text-red-300 font-bold" : "text-white"}>
            {expectedDate
              ? `${formatBrazilDate(expectedDate)}${isExpectedOverdue ? " · vencida" : ""}`
              : "— sem previsão"}
          </span>
        </div>
      </div>

      {!open ? (
        <button
          onClick={() => setOpen(true)}
          className="w-full text-xs px-3 py-1.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 font-medium border border-cyan-500/30"
        >
          📨 Registrar cobrança
        </button>
      ) : (
        <div className="space-y-2 bg-[#080b12] rounded p-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            placeholder="Ex: Mandei mensagem cobrando aprovação do wireframe. Disse que retorna até sexta."
            className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded px-2 py-1.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-cyan-500 resize-none"
          />
          <div className="flex items-center gap-2">
            <label className="text-slate-500 text-[10px]">Próxima previsão:</label>
            <input
              type="date"
              value={expectedAt}
              onChange={(e) => setExpectedAt(e.target.value)}
              className="bg-[#0a0f1a] border border-[#1e2d45] rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div className="flex gap-2">
            <button
              onClick={submit}
              disabled={saving || !text.trim()}
              className="flex-1 px-3 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium disabled:opacity-50"
            >
              {saving ? "Salvando..." : "Salvar"}
            </button>
            <button
              onClick={() => { setOpen(false); setText(""); }}
              className="px-3 py-1.5 rounded text-slate-400 hover:text-white text-xs"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Chip de etapa editável inline numa tarefa. Clica → vira input (com sugestões
 * das etapas já usadas) → Enter/blur salva. Vazio = "sem etapa".
 */
function StageChip({
  value, suggestions, onSave,
}: {
  value: string | null;
  suggestions: string[];
  onSave: (s: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");

  if (editing) {
    return (
      <>
        <input
          list="etapas-list"
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => { setEditing(false); if ((draft.trim() || null) !== (value || null)) onSave(draft); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { setEditing(false); if ((draft.trim() || null) !== (value || null)) onSave(draft); }
            if (e.key === "Escape") { setEditing(false); setDraft(value ?? ""); }
          }}
          placeholder="Etapa"
          className="bg-[#0a0f1a] border border-indigo-500/60 rounded px-1.5 py-0.5 text-[10px] text-white w-28 focus:outline-none"
        />
      </>
    );
  }

  return (
    <button
      type="button"
      onClick={() => { setDraft(value ?? ""); setEditing(true); }}
      className={
        value
          ? "px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-medium"
          : "px-1.5 py-0.5 rounded text-slate-600 border border-dashed border-slate-700 hover:text-indigo-300 hover:border-indigo-500/40"
      }
      title="Definir etapa"
    >
      {value || "+ etapa"}
    </button>
  );
}

/**
 * Editor de checklist leve (sub-passos) de uma tarefa. Guarda estado local e
 * persiste o array inteiro via PATCH a cada mudança (sem router.refresh pra não
 * recolher). O cliente vê esses passos com ✓ na página pública.
 */
function ChecklistEditor({
  projectId, taskId, initial,
}: {
  projectId: string;
  taskId: string;
  initial: ChecklistItem[];
}) {
  const [items, setItems] = useState<ChecklistItem[]>(initial);
  const [text, setText] = useState("");

  async function persist(next: ChecklistItem[]) {
    setItems(next);
    await fetch(`/api/projetos/${projectId}/tasks/${taskId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ checklist: next }),
    }).catch(() => {});
  }
  function add() {
    const t = text.trim();
    if (!t) return;
    persist([...items, { text: t, done: false, doneAt: null }]);
    setText("");
  }
  function toggle(i: number) {
    persist(items.map((x, idx) => {
      if (idx !== i) return x;
      const nowDone = !x.done;
      return { ...x, done: nowDone, doneAt: nowDone ? new Date().toISOString() : null };
    }));
  }

  const doneCount = items.filter((i) => i.done).length;

  return (
    <div className="space-y-2">
      {items.length > 0 && (
        <div className="text-[11px] text-slate-500 font-medium">{doneCount} de {items.length} concluído{doneCount === 1 ? "" : "s"}</div>
      )}
      {items.map((it, i) => (
        <div key={i} className="flex items-center gap-2.5 group/ck bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2">
          <input
            type="checkbox"
            checked={it.done}
            onChange={() => toggle(i)}
            className="w-4 h-4 rounded accent-emerald-500 cursor-pointer flex-shrink-0"
          />
          <span className={`text-sm flex-1 min-w-0 ${it.done ? "text-slate-500 line-through" : "text-slate-200"}`}>{it.text}</span>
          {it.done && it.doneAt && (
            <span className="text-[10px] text-emerald-500/90 whitespace-nowrap flex-shrink-0">
              ✓ {new Date(it.doneAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
          <button
            onClick={() => persist(items.filter((_, idx) => idx !== i))}
            className="text-slate-600 hover:text-red-400 opacity-0 group-hover/ck:opacity-100 flex-shrink-0"
            title="Remover passo"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
          placeholder="Escreva um passo e clique em Adicionar…"
          className="flex-1 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
        />
        <button onClick={add} disabled={!text.trim()} className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm font-medium flex items-center gap-1 whitespace-nowrap">
          <Plus className="w-4 h-4" /> Adicionar
        </button>
      </div>
    </div>
  );
}

/**
 * Card de um anexo dentro de um comentário. Mostra miniatura (se imagem) ou
 * linha compacta, status de aprovação (Nova/Aguardando/Alteração/Aprovada/
 * Reprovada) clicável e uma nota opcional. Todas as edições sobem via
 * onUpdate — o TaskEditor traduz pra persistComments.
 */
function CommentAttachmentCard({
  a,
  onUpdate,
  onRemove,
  editable = true,
  libraryClientId = null,
  onNewVersion,
  driveVersion,
  replacesName = null,
}: {
  a: { id: string; fileName: string; mimeType: string; size?: number; status?: AttachStatus; note?: string; rep?: string };
  onUpdate: (patch: { status?: AttachStatus; note?: string }) => void;
  onRemove?: () => void;
  editable?: boolean;
  libraryClientId?: string | null;
  /** Sobe o arquivo que SUBSTITUI este (voltou com ajuste) — liga as versões. */
  onNewVersion?: (file: File) => Promise<void>;
  /** Nova versão vinda do Google Drive: lista os arquivos com o ID da tarefa / link colado. */
  driveVersion?: DriveVersionApi;
  /** Nome do arquivo que este substitui (versão nova). */
  replacesName?: string | null;
}) {
  const isImage = /^image\//i.test(a.mimeType);
  const status = (a.status && ATTACH_STATUSES.includes(a.status) ? a.status : "nova") as AttachStatus;
  const meta = ATTACH_STATUS_META[status];
  const rejected = isRejected(status);
  const tone = status === "reprovada"
    ? { box: "border-red-500/50 bg-red-500/[0.06]", call: "bg-red-500/15 border-red-500/40 text-red-100", label: "✕ Reprovada pelo cliente", ribbon: "bg-red-600" }
    : { box: "border-orange-500/50 bg-orange-500/[0.06]", call: "bg-orange-500/15 border-orange-500/40 text-orange-100", label: "✎ Pedido de alteração", ribbon: "bg-orange-600" };
  const [menuOpen, setMenuOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(a.note ?? "");
  const menuRef = useRef<HTMLDivElement>(null);
  const versionInputRef = useRef<HTMLInputElement>(null);
  const [versionBusy, setVersionBusy] = useState<string | null>(null);
  // Nova versão: menu (computador / Drive) e o painel do Drive.
  const [versionMenu, setVersionMenu] = useState(false);
  const [drivePanel, setDrivePanel] = useState<null | { loading: boolean; code: string; found: DriveFoundFile[]; err: string | null }>(null);
  const [driveUrl, setDriveUrl] = useState("");

  async function openDrivePanel() {
    if (!driveVersion) return;
    setVersionMenu(false);
    setDrivePanel({ loading: true, code: "", found: [], err: null });
    const r = await driveVersion.load().catch(() => null);
    setDrivePanel(r ? { loading: false, code: r.code, found: r.found, err: r.searchError ?? null } : { loading: false, code: "", found: [], err: "Não consegui ler o Drive." });
  }
  async function pickDrive(p: { id?: string; url?: string }) {
    if (!driveVersion) return;
    setVersionBusy("Trazendo…");
    try {
      await driveVersion.pick(p);
      setVersionBusy(null);
      setDrivePanel(null);
      setDriveUrl("");
    } catch (err) {
      setVersionBusy(null);
      setDrivePanel((d) => (d ? { ...d, err: err instanceof Error ? err.message : "Falhou" } : d));
    }
  }

  useEffect(() => { setNoteDraft(a.note ?? ""); }, [a.note]);
  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuOpen]);

  function saveNote() {
    const v = noteDraft.trim();
    setNoteOpen(false);
    if (v === (a.note ?? "")) return;
    onUpdate({ note: v });
  }

  return (
    <div className={`border rounded-lg p-2 space-y-1.5 ${rejected ? tone.box : "bg-[#0a0f1a] border-[#1e2d45]"}`}>
      {/* Reprovada: o pedido fica EM CIMA da imagem, não escondido embaixo. */}
      {rejected && !noteOpen && (
        <div className={`rounded-md border px-2.5 py-1.5 ${tone.call}`}>
          <div className="text-[10px] font-bold uppercase tracking-wide opacity-80">{tone.label}</div>
          <div className="text-[12px] leading-snug whitespace-pre-wrap mt-0.5">
            {a.note?.trim() || <span className="opacity-60 italic">Sem detalhe nesta imagem — veja o comentário do cliente no andamento.</span>}
          </div>
        </div>
      )}
      <div className="flex items-start gap-2">
        {isImage ? (
          <a href={`/api/storage/${a.id}`} target="_blank" rel="noopener noreferrer" className="shrink-0 relative" title={a.fileName}>
            <img
              src={`/api/storage/${a.id}?v=thumb`}
              alt={a.fileName}
              loading="lazy"
              className={`w-20 h-20 object-cover rounded border border-[#1e2d45] hover:opacity-90 transition ${rejected ? "opacity-50 grayscale" : ""}`}
            />
            {rejected && (
              <span className={`absolute inset-x-0 bottom-0 text-center text-[9px] font-bold text-white py-0.5 rounded-b ${tone.ribbon}`}>
                {status === "reprovada" ? "REPROVADA" : "ALTERAR"}
              </span>
            )}
          </a>
        ) : (
          <div className="w-20 h-20 rounded border border-[#1e2d45] bg-[#0f1729] flex items-center justify-center text-xl shrink-0">📄</div>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-1 flex-wrap">
            <a
              href={`/api/storage/${a.id}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] text-indigo-300 hover:underline truncate"
              title={a.fileName}
            >
              {a.fileName}
            </a>
            <a
              href={`/api/storage/${a.id}?download=1`}
              className="text-[10px] text-slate-500 hover:text-indigo-300 shrink-0"
              title="Baixar"
            >⬇</a>
            {libraryClientId && editable && (
              <SaveToLibraryButton clientId={libraryClientId} storageObjectId={a.id} fileName={a.fileName} />
            )}
            {onRemove && editable && (
              <button
                type="button"
                onClick={onRemove}
                className="text-[10px] text-slate-600 hover:text-red-400 shrink-0"
                title="Remover deste andamento"
              >×</button>
            )}
          </div>

          {/* Pill de status + botão de nota */}
          <div className="flex items-center gap-1.5 flex-wrap relative">
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => editable && setMenuOpen((v) => !v)}
                disabled={!editable}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold ${meta.cls} ${editable ? "hover:brightness-125 cursor-pointer" : "cursor-default"}`}
                title={editable ? "Mudar status" : ""}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                {meta.label}
                {editable && <span className="opacity-60 text-[9px]">▾</span>}
              </button>
              {menuOpen && (
                <div className="absolute z-30 mt-1 left-0 min-w-[130px] bg-[#0f1729] border border-[#1e2d45] rounded-lg shadow-xl py-1">
                  {ATTACH_STATUSES.map((s) => {
                    const m = ATTACH_STATUS_META[s];
                    const cur = s === status;
                    return (
                      <button
                        key={s}
                        type="button"
                        onClick={() => {
                          onUpdate({ status: s });
                          setMenuOpen(false);
                          if (isRejected(s) && !a.note?.trim()) setNoteOpen(true);
                        }}
                        className={`w-full flex items-center gap-1.5 px-2.5 py-1 text-[11px] text-left hover:bg-[#1e2d45] ${cur ? "text-white font-semibold" : "text-slate-300"}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${m.dot}`} />
                        {m.label}
                        {cur && <span className="ml-auto text-[9px] text-slate-500">atual</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            {editable && rejected && onNewVersion && (
              <>
                <input
                  ref={versionInputRef}
                  type="file"
                  className="hidden"
                  aria-label="Arquivo da nova versão"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    setVersionBusy("Subindo…");
                    try { await onNewVersion(f); setVersionBusy(null); }
                    catch (err) { setVersionBusy(err instanceof Error ? err.message : "Falhou"); }
                  }}
                />
                <span className="relative">
                  <button
                    type="button"
                    onClick={() => (driveVersion ? setVersionMenu((v) => !v) : versionInputRef.current?.click())}
                    disabled={!!versionBusy && versionBusy.endsWith("…")}
                    className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-600/80 hover:bg-emerald-500 text-white disabled:opacity-60"
                    title="Põe o arquivo corrigido no lugar deste — o cliente vê Antes/Agora e o ajuste fica feito"
                  >
                    {versionBusy ?? "⇪ Subir nova versão"}{driveVersion && !versionBusy ? " ▾" : ""}
                  </button>
                  {versionMenu && (
                    <div className="absolute z-30 left-0 top-full mt-1 w-48 rounded-lg border border-[#1e2d45] bg-[#0d1424] p-1 shadow-xl">
                      <button type="button" onClick={() => { setVersionMenu(false); versionInputRef.current?.click(); }} className="w-full text-left text-[11px] px-2 py-1.5 rounded hover:bg-white/5 text-slate-200">💻 Do computador</button>
                      <button type="button" onClick={() => void openDrivePanel()} className="w-full text-left text-[11px] px-2 py-1.5 rounded hover:bg-white/5 text-slate-200">📁 Do Google Drive</button>
                    </div>
                  )}
                </span>
              </>
            )}
            {replacesName && (
              <span className="text-[10px] text-emerald-300/80" title={`Substitui ${replacesName}`}>↻ nova versão de {replacesName}</span>
            )}
            {editable && !noteOpen && (
              <button
                type="button"
                onClick={() => setNoteOpen(true)}
                className="text-[10px] font-semibold text-indigo-300 hover:text-indigo-200"
                title={rejected ? "O que o cliente pediu" : a.note ? "Editar descrição" : "Descrever esta arte"}
              >
                {rejected
                  ? (a.note ? "✎ editar pedido" : "+ pedido de alteração")
                  : (a.note ? "✎ editar descrição" : "+ descrição")}
              </button>
            )}
          </div>

          {/* Nota existente OU editor da nota */}
          {noteOpen ? (
            <div className="mt-1 space-y-1">
              <textarea
                autoFocus
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.preventDefault(); setNoteOpen(false); setNoteDraft(a.note ?? ""); }
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveNote(); }
                }}
                rows={2}
                placeholder={rejected ? "O que o cliente pediu pra mudar nesta imagem?" : "Ex.: cliente pediu pra mudar a cor do botão"}
                className="w-full bg-[#0f1729] border border-indigo-500/40 rounded px-2 py-1 text-[11px] text-slate-100 focus:outline-none focus:border-indigo-500 resize-y"
              />
              <div className="flex justify-end gap-1.5">
                <button type="button" onClick={() => { setNoteOpen(false); setNoteDraft(a.note ?? ""); }} className="text-[10px] text-slate-500 hover:text-white">Cancelar</button>
                <button type="button" onClick={saveNote} className="text-[10px] px-2 py-0.5 rounded bg-indigo-600/80 hover:bg-indigo-500 text-white font-medium">Salvar</button>
              </div>
            </div>
          ) : a.note && !rejected ? (
            <p className="mt-1 text-[11px] text-slate-400 italic leading-snug whitespace-pre-wrap">
              &ldquo;{a.note}&rdquo;
            </p>
          ) : null}

          {/* Nova versão vinda do Google Drive */}
          {drivePanel && (
            <div className="mt-2 rounded-md border border-emerald-500/30 bg-[#08120f] p-2 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-emerald-200">Nova versão do Google Drive</span>
                <button type="button" onClick={() => setDrivePanel(null)} className="text-[10px] text-slate-500 hover:text-white">fechar</button>
              </div>
              {drivePanel.loading && <div className="text-[11px] text-slate-400">Procurando no Drive…</div>}
              {!drivePanel.loading && drivePanel.found.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] text-slate-500">Arquivos com o ID {drivePanel.code} no nome — clique no corrigido:</div>
                  {drivePanel.found.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      disabled={!!versionBusy}
                      onClick={() => void pickDrive({ id: d.id })}
                      className="w-full text-left text-[11px] px-2 py-1 rounded border border-[#1e2d45] hover:border-emerald-500/60 text-slate-200 truncate disabled:opacity-50"
                      title={d.name}
                    >
                      {d.state === "changed" ? "↻ " : "+ "}{d.name}
                    </button>
                  ))}
                </div>
              )}
              {!drivePanel.loading && drivePanel.found.length === 0 && (
                <div className="text-[10px] text-slate-500">
                  Nenhum arquivo novo com o ID {drivePanel.code || "da tarefa"} no nome. Cole o link do arquivo corrigido:
                </div>
              )}
              <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (driveUrl.trim()) void pickDrive({ url: driveUrl.trim() }); }}>
                <input
                  value={driveUrl}
                  onChange={(e) => setDriveUrl(e.target.value)}
                  placeholder="ou cole o link do arquivo no Drive"
                  className="flex-1 min-w-0 bg-[#0a0f1a] border border-[#1e2d45] rounded px-2 py-1 text-[11px] text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-500/60"
                />
                <button type="submit" disabled={!!versionBusy || !driveUrl.trim()} className="text-[11px] font-semibold px-2 rounded bg-emerald-600/80 hover:bg-emerald-500 text-white disabled:opacity-50">Usar</button>
              </form>
              {drivePanel.err && <div className="text-[10px] text-amber-300">{drivePanel.err}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type DriveFoundFile = { id: string; name: string; mimeType: string; state: "new" | "changed" };
type DriveVersionApi = {
  load: () => Promise<{ code: string; found: DriveFoundFile[]; searchError?: string | null }>;
  pick: (p: { id?: string; url?: string }) => Promise<void>;
};

/**
 * Editor inline de uma tarefa: título, descrição, início/fim, e um atalho pra
 * adicionar link/anexo direto na tarefa (cria ProjectMaterial com taskId).
 */
function TaskEditor({ projectId, task, onClose, stageSuggestions, tagSuggestions = [], depOptions = [], serviceSteps, hasClickup, availableUsers, clientId = null, hasApprovalGroup = false }: { projectId: string; task: InternalTask; onClose: () => void; stageSuggestions: string[]; tagSuggestions?: string[]; depOptions?: DepOption[]; serviceSteps: { id: string; name: string; order: number; taskCount: number; doneCount: number; flow?: Flow | null }[]; hasClickup: boolean; availableUsers: { id: string; name: string }[]; clientId?: string | null; hasApprovalGroup?: boolean }) {
  const router = useRouter();
  const [title, setTitle] = useState(task.title);
  const [stage, setStage] = useState(task.stage ?? "");
  const [svcId, setSvcId] = useState(task.projectServiceId ?? "");
  const [description, setDescription] = useState(task.description ?? "");
  const [startDate, setStartDate] = useState(toDateInputValue(task.startDate));
  const [dueDate, setDueDate] = useState(toDateInputValue(task.dueDate));
  // O prazo pode mudar no servidor com o modal aberto (ajuste do cliente soma
  // dias úteis): acompanha, senão o próximo auto-save devolveria o antigo.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDueDate(toDateInputValue(task.dueDate));
  }, [task.dueDate]);
  const [saving, setSaving] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const dirtyRef = useRef(false);
  const [taskStatus, setTaskStatus] = useState(task.status);
  const [flowStatus, setFlowStatus] = useState<string | null>(task.flowStatus);
  // Fluxo de status da etapa escolhida (do serviço ou trocado na etapa).
  const editorFlow = serviceSteps.find((s) => s.id === svcId)?.flow ?? DEFAULT_FLOW;
  const flowAtual = effectiveFlowStatus(editorFlow, flowStatus, taskStatus);
  const [assigneeId, setAssigneeId] = useState(task.assigneeId ?? "");
  const [tags, setTags] = useState<string[]>(task.tags);
  const [deps, setDeps] = useState<string[]>(task.dependsOnIds);
  const [depErr, setDepErr] = useState<string | null>(null);
  const depById = new Map(depOptions.map((d) => [d.id, d]));
  const depsPendentes = deps.map((id) => depById.get(id)).filter((d): d is DepOption => !!d && !d.done);

  // Dependência grava na hora, igual etiqueta. Erro (ciclo, etc.) volta pro que era.
  async function saveDeps(next: string[]) {
    const before = deps;
    setDeps(next);
    setDepErr(null);
    setAutoSaving(true);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ dependsOnIds: next }),
    }).catch(() => null);
    setAutoSaving(false);
    if (res?.ok) { setSavedAt(Date.now()); return; }
    setDeps(before);
    const d = await res?.json().catch(() => null);
    setDepErr(d?.error ?? "Não foi possível salvar a dependência.");
  }

  // Etiqueta grava na hora (adicionar/tirar é um clique — não espera o blur).
  async function saveTags(next: string[]) {
    const before = tags;
    setTags(next);
    setAutoSaving(true);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ tags: next }),
    }).catch(() => null);
    setAutoSaving(false);
    if (res?.ok) setSavedAt(Date.now());
    else setTags(before);
  }

  // Aviso de "salvo" some sozinho depois de 2s — é confirmação, não estado fixo.
  useEffect(() => {
    if (!savedAt) return;
    const id = setTimeout(() => setSavedAt(null), 2000);
    return () => clearTimeout(id);
  }, [savedAt]);

  // Passo do fluxo personalizado da etapa: grava o passo e a fase vem junto.
  async function changeFlowStatus(id: string, phase: string) {
    const antes = { s: taskStatus, f: flowStatus };
    setTaskStatus(phase);
    setFlowStatus(id);
    setAutoSaving(true);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ flowStatus: id }),
    }).catch(() => null);
    setAutoSaving(false);
    if (res?.ok) { setSavedAt(Date.now()); void loadEvents(); router.refresh(); }
    else { setTaskStatus(antes.s); setFlowStatus(antes.f); }
  }

  async function changeStatus(next: string) {
    setTaskStatus(next);
    setAutoSaving(true);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ status: next }),
    }).catch(() => null);
    setAutoSaving(false);
    if (res?.ok) { setSavedAt(Date.now()); void loadEvents(); }
    else setTaskStatus(task.status);
  }

  // Feed de ações (ProjectTaskEvent): status, responsável, prazo, arquivos,
  // aprovação de arte. Intercalado com os comentários na coluna da direita.
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [adjustments, setAdjustments] = useState<TimelineAdjustment[]>([]);
  // Coluna da direita: conversa (andamento) ou linha do tempo com os marcos.
  const [rightTab, setRightTab] = useState<"feed" | "tl">(task.status === "AGUARDANDO_CLIENTE" ? "tl" : "feed");
  async function loadEvents() {
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}`).catch(() => null);
    if (!res?.ok) return;
    const data = await res.json().catch(() => null);
    if (Array.isArray(data?.adjustments)) setAdjustments(data.adjustments);
    if (Array.isArray(data?.events)) {
      // Troca de passo do fluxo já conta a história: esconde a troca de fase
      // gravada no mesmo instante (senão aparece "mudou o status" duas vezes).
      const list = data.events as TaskEvent[];
      const flowAt = list.filter((e) => e.type === "FLOW_STATUS").map((e) => new Date(e.createdAt).getTime());
      setEvents(list.filter((e) => e.type !== "STATUS" || !flowAt.some((t) => Math.abs(t - new Date(e.createdAt).getTime()) < 5000)));
    }
  }
  useEffect(() => { void loadEvents(); }, [task.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [matTitle, setMatTitle] = useState("");
  const [matUrl, setMatUrl] = useState("");
  const [matMsg, setMatMsg] = useState("");
  const [linkOpen, setLinkOpen] = useState(false); // composer de link externo
  const [comments, setComments] = useState(task.comments);
  const [newComment, setNewComment] = useState("");
  const [commentInternal, setCommentInternal] = useState(false);
  // Anexos/links "presos" ao PRÓXIMO comentário — publicados junto no addComment.
  // O upload já vai pro MinIO como DRAFT (marcado em StorageObject) e vira
  // definitivo quando o comentário é publicado.
  const [draftAttachments, setDraftAttachments] = useState<StoredFile[]>([]);
  const [draftLinks, setDraftLinks] = useState<{ url: string; title: string }[]>([]);
  const [uploadingDraft, setUploadingDraft] = useState<{ key: string; name: string; pct: number; error?: string }[]>([]);
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  const [linkFormUrl, setLinkFormUrl] = useState("");
  const [linkFormTitle, setLinkFormTitle] = useState("");
  const commentFileInputRef = useRef<HTMLInputElement>(null);
  const [attachRefreshKey, setAttachRefreshKey] = useState(0);

  async function pickCommentFiles(list: FileList | null) {
    if (!list?.length) return;
    for (const file of Array.from(list)) {
      const key = `${Date.now()}-${Math.random()}`;
      setUploadingDraft((u) => [...u, { key, name: file.name, pct: 0 }]);
      try {
        const saved = await uploadFile(file, { projectTaskId: task.id }, {
          onProgress: (pct) => setUploadingDraft((u) => u.map((x) => (x.key === key ? { ...x, pct } : x))),
        });
        setDraftAttachments((prev) => [...prev, saved]);
        setUploadingDraft((u) => u.filter((x) => x.key !== key));
      } catch (e: any) {
        setUploadingDraft((u) => u.map((x) => (x.key === key ? { ...x, error: e?.message ?? "Erro" } : x)));
      }
    }
  }

  function addDraftLink() {
    const url = linkFormUrl.trim();
    if (!url) return;
    const title = linkFormTitle.trim();
    setDraftLinks((prev) => [...prev, title ? { url, title } : { url, title: "" }]);
    setLinkFormUrl("");
    setLinkFormTitle("");
    setLinkFormOpen(false);
  }
  const [visible, setVisible] = useState(task.visibleToClient);
  const [pushing, setPushing] = useState(false);

  // Sincroniza SÓ esta tarefa com o ClickUp (título, datas, descritivo,
  // comentários, conclusão + imagens novas) — sem rodar o projeto inteiro.
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  async function syncFromClickup() {
    if (syncing) return;
    setSyncing(true);
    setSyncMsg(null);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}/sync-clickup`, { method: "POST" }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setSyncing(false);
    if (!res?.ok) { setSyncMsg(d?.error ?? "Falha ao sincronizar"); return; }
    const t = d?.task;
    if (t) {
      setTitle(t.title);
      setDescription(t.description ?? "");
      setStartDate(toDateInputValue(t.startDate));
      setDueDate(toDateInputValue(t.dueDate));
      setTaskStatus(t.status);
      setComments(t.comments ?? []);
    }
    setAttachRefreshKey((k) => k + 1);
    void loadEvents();
    router.refresh();
    setSyncMsg(d?.pendingImages
      ? `Sincronizada · ${d.pendingImages} imagem${d.pendingImages > 1 ? "ns" : ""} no ClickUp pra escolher em "Anexos no ClickUp"`
      : "Sincronizada ✓");
    setTimeout(() => setSyncMsg(null), 7000);
  }

  async function pushToClickup() {
    setPushing(true);
    await fetch(`/api/projetos/${projectId}/tasks/${task.id}/push-clickup`, { method: "POST" }).catch(() => {});
    setPushing(false);
    router.refresh();
  }

  async function toggleVisible() {
    const v = !visible;
    setVisible(v);
    await fetch(`/api/projetos/${projectId}/tasks/${task.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ visibleToClient: v }),
    }).catch(() => {});
    router.refresh();
  }

  const inCls = "w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500";

  // Edição de comentário publicado (só os da equipe).
  const [editCm, setEditCm] = useState<{ i: number; text: string } | null>(null);
  const editCmRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  async function saveEditedComment() {
    if (!editCm) return;
    const text = editCm.text.trim();
    const c = comments[editCm.i];
    setEditCm(null);
    if (!c || text === (c.text ?? "").trim()) return;
    if (!text && !c.attachments?.length && !c.links?.length) return; // vazio = use o apagar
    await persistComments(comments.map((x, idx) => (idx === editCm.i ? { ...x, text, ed: new Date().toISOString() } : x)));
  }

  async function persistComments(next: any[]) {
    setComments(next);
    await fetch(`/api/projetos/${projectId}/tasks/${task.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ comments: next }),
    }).catch(() => {});
    void loadEvents();
    router.refresh();
  }

  // Arquivo subido pelo painel "Arquivos" também vira um item no andamento —
  // assim fica datado no feed e ganha status/descrição como os do 📎.
  async function logPanelUpload(f: StoredFile) {
    const snap = { id: f.id, fileName: f.fileName, mimeType: f.mimeType, size: f.size };
    setComments((prev) => [...prev, { text: "", at: new Date().toISOString(), attachments: [snap] } as any]);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}/comment`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ text: "", attachments: [snap] }),
    }).catch(() => null);
    if (res?.ok) {
      const data = await res.json().catch(() => null);
      if (data?.comments) setComments(data.comments);
    }
    void loadEvents();
  }

  // Arquivo excluído do storage: tira ele dos andamentos (senão fica miniatura
  // quebrada) e descarta andamento que ficou vazio.
  function dropDeletedFile(f: StoredFile) {
    const next = comments
      .map((c: any) => {
        if (!c.attachments?.some((a: any) => a.id === f.id)) return c;
        const rest = c.attachments.filter((a: any) => a.id !== f.id);
        return { ...c, attachments: rest.length ? rest : undefined };
      })
      .filter((c: any) => c.text?.trim() || c.attachments?.length || c.links?.length);
    if (next.length !== comments.length || next.some((c, i) => c !== comments[i])) {
      void persistComments(next);
    } else {
      void loadEvents();
    }
  }

  // Muta um anexo dentro de um comentário (status/note) sem reescrever texto.
  function updateAttachment(commentIdx: number, attachId: string, patch: { status?: AttachStatus; note?: string }) {
    const next = comments.map((c, i) => {
      if (i !== commentIdx) return c;
      const atts = ((c as any).attachments ?? []).map((a: any) =>
        a.id === attachId ? { ...a, ...patch, ...(patch.note === "" ? { note: undefined } : {}) } : a
      );
      return { ...c, attachments: atts };
    });
    void persistComments(next);
  }

  function removeAttachmentFromComment(commentIdx: number, attachId: string) {
    const c = comments[commentIdx] as any;
    if (!c) return;
    const remaining = (c.attachments ?? []).filter((a: any) => a.id !== attachId);
    // Se o comentário fica sem texto, sem anexos E sem links, remove ele todo.
    const hasContent = (c.text?.trim() || (c.links?.length ?? 0) > 0 || remaining.length > 0);
    const next = hasContent
      ? comments.map((x, i) => (i === commentIdx ? { ...x, attachments: remaining.length ? remaining : undefined } : x))
      : comments.filter((_, i) => i !== commentIdx);
    void persistComments(next);
  }
  // Nova versão de um arquivo que voltou com ajuste: sobe e publica num
  // andamento próprio, ligado ao anterior (rep). O servidor marca o ajuste
  // daquele arquivo como feito.
  type AttRef = { id: string; fileName: string; rep?: string };
  const allAtts = (): AttRef[] => (comments as { attachments?: AttRef[] }[]).flatMap((c) => c.attachments ?? []);
  const attNameOf = (id: string) => allAtts().find((x) => x.id === id)?.fileName ?? null;
  const hasNewVersion = (id: string) => allAtts().some((x) => x.rep === id);

  // Drive ligado no servidor? (sem isso o botão fica só "do computador")
  const [driveOn, setDriveOn] = useState(false);
  useEffect(() => {
    let vivo = true;
    fetch(`/api/projetos/${projectId}/tasks/${task.id}/drive`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (vivo) setDriveOn(!!d?.enabled); }).catch(() => {});
    return () => { vivo = false; };
  }, [projectId, task.id]);

  function driveVersionFor(oldId: string): DriveVersionApi {
    const base = `/api/projetos/${projectId}/tasks/${task.id}/drive`;
    return {
      load: async () => {
        const r = await fetch(base);
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(d?.error ?? "Falhou");
        return { code: d.code, found: d.found ?? [], searchError: d.searchError };
      },
      pick: async (p) => {
        const r = await fetch(base, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...(p.id ? { ids: [p.id] } : { url: p.url }), rep: oldId }),
        });
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(d?.error ?? "Falhou");
        if (!d.imported && !d.versions) throw new Error(d.errors?.[0] ?? "Nada foi trazido.");
        if (Array.isArray(d.comments)) setComments(d.comments as typeof comments);
        setAttachRefreshKey((k) => k + 1);
        void loadEvents();
        router.refresh();
      },
    };
  }

  async function uploadNewVersion(oldId: string, file: File) {
    const saved = await uploadFile(file, { projectTaskId: task.id });
    const snap = { id: saved.id, fileName: saved.fileName, mimeType: saved.mimeType, size: saved.size, rep: oldId };
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}/comment`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ text: "", attachments: [snap] }),
    }).catch(() => null);
    if (!res?.ok) throw new Error("Não salvou");
    const data = await res.json().catch(() => null);
    if (data?.comments) setComments(data.comments);
    setAttachRefreshKey((k) => k + 1);
    void loadEvents();
    router.refresh();
  }

  async function addComment() {
    const text = newComment.trim();
    const attaches = draftAttachments;
    const links = draftLinks;
    if (!text && attaches.length === 0 && links.length === 0) return;
    const internal = commentInternal;
    setNewComment("");
    setCommentInternal(false);
    setDraftAttachments([]);
    setDraftLinks([]);
    // Snapshot metadata mínimo dos anexos — o binário mora no MinIO.
    const attSnapshot = attaches.map((a) => ({
      id: a.id, fileName: a.fileName, mimeType: a.mimeType, size: a.size,
    }));
    // Otimista + sobe pro ClickUp (se a tarefa for vinculada) via endpoint dedicado.
    const baseC: any = { text, at: new Date().toISOString() };
    if (internal) baseC.vis = false;
    if (attSnapshot.length) baseC.attachments = attSnapshot;
    if (links.length) baseC.links = links;
    setComments((prev) => [...prev, baseC]);
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}/comment`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({
        text,
        ...(internal ? { vis: false } : {}),
        ...(attSnapshot.length ? { attachments: attSnapshot } : {}),
        ...(links.length ? { links } : {}),
      }),
    }).catch(() => null);
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.comments) setComments(data.comments);
    }
    // Força o painel geral de Arquivos refetch — os anexos do comentário
    // também aparecem lá (mesma tarefa).
    setAttachRefreshKey((k) => k + 1);
    void loadEvents();
    router.refresh();
  }

  function payload() {
    return {
      title:       title.trim(),
      ...(serviceSteps.length > 0 ? { projectServiceId: svcId || null } : { stage: stage.trim() || null }),
      description: description.trim() || null,
      startDate:   fromDateInputValue(startDate),
      dueDate:     fromDateInputValue(dueDate),
      assigneeId:  assigneeId || null,
    };
  }

  async function persist() {
    if (!title.trim()) return false;
    const res = await fetch(`/api/projetos/${projectId}/tasks/${task.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(payload()),
    }).catch(() => null);
    return !!res?.ok;
  }

  // Auto-save ao sair do campo — evita ter que clicar em Salvar o tempo todo.
  // Não fecha o modal nem dá refresh (refresh remontaria o formulário no meio
  // da edição); a lista se atualiza quando o modal fecha.
  async function saveQuiet() {
    if (!title.trim()) return;
    setAutoSaving(true);
    const ok = await persist();
    setAutoSaving(false);
    if (ok) {
      setSavedAt(Date.now());
      dirtyRef.current = false;
      void loadEvents();
    }
  }

  async function save() {
    if (!title.trim()) return;
    setSaving(true);
    await persist();
    setSaving(false);
    onClose();
    router.refresh();
  }

  async function addMaterial() {
    if (!matTitle.trim() || !matUrl.trim()) { setMatMsg("Preencha título e link."); return; }
    setMatMsg("");
    const res = await fetch(`/api/projetos/${projectId}/materiais`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ kind: "LINK", taskId: task.id, title: matTitle.trim(), url: matUrl.trim() }),
    });
    if (res.ok) { setMatTitle(""); setMatUrl(""); setMatMsg("✓ adicionado"); router.refresh(); }
    else setMatMsg("Falha ao adicionar.");
  }

  async function removeMaterial(materialId: string) {
    const res = await fetch(`/api/projetos/${projectId}/materiais/${materialId}`, { method: "DELETE" });
    if (res.ok) router.refresh();
  }

  // Upload de print pro descritivo: lê o arquivo em base64, cria um material
  // INLINE e devolve o id (o token [[img:id]] é inserido pelo editor).
  const descMediaUrl = (mid: string) => `/api/projetos/${projectId}/materiais/${mid}/media`;
  async function uploadDescImage(file: File): Promise<string | null> {
    const dataUrl: string = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error("read"));
      r.readAsDataURL(file);
    }).catch(() => "") as string;
    if (!dataUrl) return null;
    const res = await fetch(`/api/projetos/${projectId}/materiais`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ kind: "INLINE", taskId: task.id, title: file.name || "Print", mediaBase64: dataUrl }),
    });
    if (!res.ok) return null;
    const m = await res.json();
    return (m?.id as string) ?? null;
  }

  const pill = (on: boolean, tone: "amber" | "emerald") =>
    `flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold transition-colors ${
      on
        ? tone === "amber"
          ? "bg-amber-500/15 border-amber-500/40 text-amber-200"
          : "bg-emerald-500/15 border-emerald-500/40 text-emerald-200"
        : "bg-[#0a0f1a] border-[#1e2d45] text-slate-500 hover:text-slate-300"
    }`;

  const fmt = (iso: string) =>
    new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });

  // Situação do prazo — em dias-calendário, pra "vence hoje" não virar atraso.
  const prazo = (() => {
    if (taskStatus === "APROVADO") return { msg: "concluída", late: false, soon: false };
    if (!dueDate) return { msg: "", late: false, soon: false };
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const fim = new Date(`${dueDate}T00:00:00`);
    const dias = Math.round((fim.getTime() - hoje.getTime()) / 86400000);
    if (dias < 0)  return { msg: `atrasada ${Math.abs(dias)} dia${Math.abs(dias) > 1 ? "s" : ""}`, late: true,  soon: false };
    if (dias === 0) return { msg: "vence hoje",  late: false, soon: true };
    if (dias <= 3)  return { msg: `faltam ${dias} dia${dias > 1 ? "s" : ""}`, late: false, soon: true };
    return { msg: `no prazo · ${dias} dias`, late: false, soon: false };
  })();

  return (
    <div className="flex flex-col h-full min-h-0 relative">
      {/* Aviso de salvamento — flutua no canto, aparece só quando acontece algo */}
      {(autoSaving || savedAt) && (
        <div className={`absolute bottom-3 right-3 z-10 pointer-events-none flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium shadow-lg transition-opacity ${
          autoSaving
            ? "bg-[#0f1729] border-[#1e2d45] text-slate-400"
            : "bg-emerald-500/15 border-emerald-500/40 text-emerald-200"
        }`}>
          {autoSaving ? "salvando…" : <><Check className="w-3 h-3" strokeWidth={3} /> salvo</>}
        </div>
      )}

      {/* Título — único no modal (o cabeçalho não repete mais) */}
      <input
        value={title}
        onChange={(e) => { setTitle(e.target.value); dirtyRef.current = true; }}
        onBlur={saveQuiet}
        placeholder="Título da tarefa"
        className="shrink-0 w-full bg-transparent border-0 text-white text-lg font-semibold tracking-tight px-1 -mx-1 mb-2 rounded focus:outline-none focus:bg-[#0a0f1a] placeholder-slate-600"
      />

      {/* Dependência pendente — só avisa, não trava. */}
      {depsPendentes.length > 0 && taskStatus !== "APROVADO" && (
        <div className="shrink-0 mb-2 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <Clock className="w-3.5 h-3.5 mt-0.5 flex-none" />
          <span>
            <b>Aguardando:</b> {depsPendentes.map((d) => d.title).join(" · ")}
            <span className="text-amber-300/60"> — {depsPendentes.length > 1 ? "essas tarefas ainda não foram concluídas" : "essa tarefa ainda não foi concluída"}.</span>
          </span>
        </div>
      )}

      {/* Trilha de status (uma linha inteira) — ação principal. Etapa com
          fluxo personalizado mostra os passos do fluxo no lugar das 4 fases. */}
      {editorFlow ? (
        <div className="shrink-0 mb-2 flex flex-wrap items-center gap-1" title={`Fluxo: ${editorFlow.name}`}>
          {editorFlow.statuses.map((s, i) => {
            const cur = editorFlow.statuses.findIndex((x) => x.id === flowAtual?.id);
            const isCur = s.id === flowAtual?.id;
            const passed = i < cur;
            const c = colorCls(s.color);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => { if (!isCur) void changeFlowStatus(s.id, s.phase); }}
                title={`Marcar como ${s.name}`}
                className={`${editorFlow.statuses.length <= 5 ? "flex-1" : ""} flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md border text-[11px] font-semibold transition-colors ${
                  isCur ? c.badge : passed
                    ? "bg-[#0f1729] border-[#1e2d45] text-slate-400"
                    : "bg-[#0a0f1a] border-[#1e2d45] text-slate-600 hover:text-slate-300"
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${isCur || passed ? c.dot : "bg-slate-700"}`} />
                {s.name}
              </button>
            );
          })}
        </div>
      ) : (
      <div className="shrink-0 mb-2 flex items-center gap-1">
        {TASK_STATUS.map((s, i) => {
          const cur = TASK_STATUS.findIndex((x) => x.id === taskStatus);
          const isCur = s.id === taskStatus;
          const passed = i < cur;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => changeStatus(s.id)}
              title={`Marcar como ${s.label}`}
              className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md border text-[11px] font-semibold transition-colors ${
                isCur ? s.badge : passed
                  ? "bg-[#0f1729] border-[#1e2d45] text-slate-400"
                  : "bg-[#0a0f1a] border-[#1e2d45] text-slate-600 hover:text-slate-300"
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${isCur || passed ? s.dot : "bg-slate-700"}`} />
              {s.label}
            </button>
          );
        })}
      </div>
      )}

      <TaskApprovalBar
        projectId={projectId}
        taskId={task.id}
        status={taskStatus}
        approval={task.approval}
        hasGroup={hasApprovalGroup}
        onStatus={setTaskStatus}
        hasHighlights={comments.some((c: any) => c.by !== "client" && c.hl && c.text?.trim())}
      />
      {task.approval && (
        <TaskAdjustments projectId={projectId} taskId={task.id} status={taskStatus} onStatus={setTaskStatus} />
      )}

      {/* Linha única de metadados: datas + prazo + toggles (Cliente vê / ClickUp).
          Antes eram 2 linhas separadas com border — agora tudo num strip compacto. */}
      <div className="shrink-0 flex items-center gap-3 flex-wrap text-[11px] pb-2 mb-3 border-b border-[#1e2d45]">
        <label className="flex items-center gap-1.5 text-slate-500">
          Início
          <input type="date" value={startDate} onChange={(e) => { setStartDate(e.target.value); dirtyRef.current = true; }} onBlur={saveQuiet}
            className="bg-[#0a0f1a] border border-[#1e2d45] rounded px-1.5 py-0.5 text-slate-200 focus:outline-none focus:border-indigo-500" />
        </label>
        <label className="flex items-center gap-1.5 text-slate-500">
          Prazo
          <input type="date" value={dueDate} onChange={(e) => { setDueDate(e.target.value); dirtyRef.current = true; }} onBlur={saveQuiet}
            className={`bg-[#0a0f1a] border rounded px-1.5 py-0.5 text-slate-200 focus:outline-none focus:border-indigo-500 ${prazo.late ? "border-red-500/50" : "border-[#1e2d45]"}`} />
        </label>
        {prazo.msg && (
          <span className={`font-semibold ${prazo.late ? "text-red-300" : prazo.soon ? "text-amber-300" : "text-emerald-300"}`}>
            {prazo.msg}
          </span>
        )}
        {task.originalDueDate && toDateInputValue(task.originalDueDate) !== dueDate && (
          <span
            className="text-violet-300/90 text-[11px]"
            title="Prazo combinado antes das alterações pedidas pelo cliente (ou da mudança à mão). A linha do tempo mostra cada mudança."
          >
            original <span className="line-through">{formatBrazilDate(task.originalDueDate)}</span>
          </span>
        )}
        <div className="flex items-center gap-2 flex-wrap ml-auto">
          <button type="button" onClick={toggleVisible} className={pill(visible, "emerald")} title="Aparece no painel do cliente">
            {visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            {visible ? "Cliente vê" : "Só interna"}
          </button>
          {hasClickup && (
            task.clickupTaskId ? (
              <div className="flex items-center gap-1.5">
                {syncMsg && <span className="text-[11px] text-[#b9aefb]">{syncMsg}</span>}
                <div className="flex items-center rounded-full border border-[#7b68ee]/40 bg-[#7b68ee]/10 text-[11px] font-semibold text-[#b9aefb] overflow-hidden">
                  <button
                    type="button"
                    onClick={syncFromClickup}
                    disabled={syncing}
                    className="flex items-center gap-1.5 pl-2.5 pr-2 py-1 hover:bg-[#7b68ee]/20 disabled:opacity-60"
                    title="Puxa do ClickUp só esta tarefa: título, datas, descritivo e comentários. Imagens você escolhe em Anexos no ClickUp"
                  >
                    <RefreshCw className={`w-3 h-3 ${syncing ? "animate-spin" : ""}`} />
                    {syncing ? "Sincronizando…" : "Sincronizar"}
                  </button>
                  <a
                    href={`https://app.clickup.com/t/${task.clickupTaskId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 pl-2 pr-2.5 py-1 border-l border-[#7b68ee]/30 hover:bg-[#7b68ee]/20"
                    title="Abrir no ClickUp"
                  >
                    ClickUp <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={pushToClickup}
                disabled={pushing}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[#7b68ee]/40 bg-[#7b68ee]/10 hover:bg-[#7b68ee]/20 text-[11px] font-semibold text-[#b9aefb] disabled:opacity-50"
                title="Cria no ClickUp e passa a sincronizar"
              >
                <RefreshCw className="w-3 h-3" /> {pushing ? "Enviando…" : "Sincronizar ClickUp"}
              </button>
            )
          )}
        </div>
      </div>

      {/* Duas colunas: esquerda = a tarefa (descrição + anexos + links + campos)
          direita = andamento (log + comentários + composer). Anexos/Links são
          complemento da descrição, então moram com ela — a direita fica focada
          no que muda: mensagens novas. */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-5">

        {/* ─── ESQUERDA: descrição + complementos (anexos, links) + campos ─── */}
        <div className="min-h-0 overflow-y-auto pr-1 space-y-4">
          <div>
            <label className="text-slate-400 text-xs font-semibold uppercase tracking-wide block mb-1">
              Descrição <span className="text-slate-600 normal-case">(o cliente vê · cole prints aqui)</span>
            </label>
            <DescricaoEditor
              value={description}
              onChange={(v: string) => { setDescription(v); dirtyRef.current = true; }}
              onBlur={saveQuiet}
              onUpload={uploadDescImage}
              mediaUrl={descMediaUrl}
              rows={10}
              placeholder="O que será feito nesta tarefa… (cole um print pra ilustrar)"
              className={`${inCls} resize-y`}
            />
          </div>

          {/* Complementos da descrição: arquivos + links (antes moravam à direita) */}
          <AttachmentsPanel
            target={{ projectTaskId: task.id }}
            title="Arquivos"
            refreshKey={attachRefreshKey}
            onUploaded={(f) => void logPanelUpload(f)}
            onDeleted={dropDeletedFile}
            libraryClientId={clientId}
          />

          {/* Gerar a arte por IA aqui mesmo: a imagem pronta entra em Arquivos
              (e vai pro ClickUp quando a tarefa está espelhada). */}
          <TaskImageGen
            projectId={projectId}
            taskId={task.id}
            onAttached={() => { setAttachRefreshKey((k) => k + 1); void loadEvents(); }}
          />

          <TaskDriveImport
            projectId={projectId}
            taskId={task.id}
            refreshKey={attachRefreshKey}
            onImported={() => { setAttachRefreshKey((k) => k + 1); void loadEvents(); router.refresh(); }}
          />

          {task.clickupTaskId && (
            <ClickupAttachments
              projectId={projectId}
              taskId={task.id}
              refreshKey={attachRefreshKey}
              onImported={() => { setAttachRefreshKey((k) => k + 1); void loadEvents(); router.refresh(); }}
            />
          )}

          <div>
            <label className="text-slate-400 text-xs font-semibold uppercase tracking-wide flex items-center gap-1 mb-1">
              <Link2 className="w-3 h-3" /> Links
            </label>
            {task.materials.length > 0 && (
              <div className="space-y-1 mb-1.5">
                {task.materials.map((m) => (
                  <div key={m.id} className="flex items-center gap-2 text-xs bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2.5 py-1.5 group/mat">
                    <Link2 className="w-3 h-3 text-slate-500 shrink-0" />
                    {m.url ? (
                      <a href={m.url} target="_blank" rel="noopener noreferrer" className="text-indigo-300 hover:underline truncate flex-1" title={m.url}>{m.title}</a>
                    ) : (
                      <span className="text-slate-300 truncate flex-1">{m.title}</span>
                    )}
                    <button type="button" onClick={() => removeMaterial(m.id)} className="text-slate-600 hover:text-red-400 shrink-0 opacity-0 group-hover/mat:opacity-100" title="Remover">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {!linkOpen ? (
              <button
                type="button"
                onClick={() => setLinkOpen(true)}
                className="flex items-center gap-1.5 text-[11px] text-slate-600 hover:text-indigo-300 transition-colors"
              >
                <Plus className="w-3 h-3" /> Adicionar link
              </button>
            ) : (
              <div className="space-y-1.5 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg p-2">
                <input autoFocus value={matTitle} onChange={(e) => setMatTitle(e.target.value)} placeholder="Título (ex.: Vídeo da reunião)" className={inCls} />
                <input value={matUrl} onChange={(e) => setMatUrl(e.target.value)} placeholder="https://…" className={inCls} />
                <div className="flex gap-1.5">
                  <button type="button" onClick={async () => { await addMaterial(); setLinkOpen(false); }} className="flex-1 px-2 py-1 rounded-md bg-indigo-600/80 hover:bg-indigo-500 text-white text-[11px] font-medium">Adicionar</button>
                  <button type="button" onClick={() => { setLinkOpen(false); setMatMsg(""); }} className="px-2 py-1 text-slate-500 hover:text-white text-[11px]">Cancelar</button>
                </div>
                {matMsg && <p className="text-[10px] text-slate-500">{matMsg}</p>}
              </div>
            )}
          </div>

          <div>
            <label className="text-slate-400 text-xs font-semibold uppercase tracking-wide block mb-1">Checklist / sub-passos</label>
            <ChecklistEditor projectId={projectId} taskId={task.id} initial={task.checklist} />
          </div>

          <TaskClientReportFields
            projectId={projectId}
            taskId={task.id}
            initialSummary={task.clientSummary}
            initialMinutes={task.estimatedMinutes}
            defaultMinutes={task.defaultMinutes}
            inCls={inCls}
          />

          <div className="pt-3 border-t border-[#1e2d45] space-y-3">
            <div>
              <label className="text-slate-400 text-xs font-semibold uppercase tracking-wide block mb-1">Responsável</label>
              <select
                value={assigneeId}
                onChange={(e) => { setAssigneeId(e.target.value); dirtyRef.current = true; }}
                onBlur={saveQuiet}
                className={inCls}
              >
                <option value="">— sem responsável —</option>
                {availableUsers.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                <option value={CLAUDE_ASSIGNEE}>{CLAUDE_LABEL}</option>
              </select>
              <p className="text-[10px] text-slate-600 mt-1">
                Quem vai executar. A tarefa passa a aparecer no “Minhas tarefas” dessa pessoa.
              </p>
            </div>
            <div>
              <label className="text-slate-400 text-xs font-semibold uppercase tracking-wide block mb-1">{serviceSteps.length > 0 ? "Serviço / etapa" : "Etapa"}</label>
              {serviceSteps.length > 0 ? (
                <select value={svcId} onChange={(e) => { setSvcId(e.target.value); dirtyRef.current = true; }} onBlur={saveQuiet} className={inCls}>
                  <option value="">— sem serviço —</option>
                  {serviceSteps.map((s, i) => <option key={s.id} value={s.id}>{String(i + 1).padStart(2, "0")} · {s.name}</option>)}
                </select>
              ) : (
                <>
                  <input list="etapas-list" value={stage} onChange={(e) => { setStage(e.target.value); dirtyRef.current = true; }} onBlur={saveQuiet} placeholder="Ex.: Diagnóstico" className={inCls} />
                  <datalist id="etapas-list">{stageSuggestions.map((s) => <option key={s} value={s} />)}</datalist>
                </>
              )}
            </div>
            <div>
              <label className="text-slate-400 text-xs font-semibold uppercase tracking-wide block mb-1">Etiquetas</label>
              <TagEditor value={tags} onChange={saveTags} suggestions={tagSuggestions} />
            </div>
            <div>
              <label className="text-slate-400 text-xs font-semibold uppercase tracking-wide block mb-1">Depende de</label>
              {deps.length > 0 && (
                <div className="space-y-1 mb-1.5">
                  {deps.map((id) => {
                    const d = depById.get(id);
                    if (!d) return null;
                    return (
                      <div key={id} className="flex items-center gap-2 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs">
                        {d.done
                          ? <Check className="w-3.5 h-3.5 text-emerald-400 flex-none" strokeWidth={3} aria-label="Concluída" />
                          : <Clock className="w-3.5 h-3.5 text-amber-300 flex-none" aria-label="Ainda não concluída" />}
                        <span className={`min-w-0 flex-1 truncate ${d.done ? "text-slate-500 line-through" : "text-slate-200"}`} title={`${d.etapa} › ${d.title}`}>
                          <span className="text-slate-500">{d.etapa} › </span>{d.title}
                        </span>
                        <button type="button" onClick={() => saveDeps(deps.filter((x) => x !== id))} className="text-slate-600 hover:text-red-400" aria-label={`Tirar dependência ${d.title}`}>
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              <select
                value=""
                onChange={(e) => { if (e.target.value) saveDeps([...deps, e.target.value]); }}
                className={inCls}
              >
                <option value="">+ precisa de outra tarefa pronta antes…</option>
                {Array.from(new Set(depOptions.map((d) => d.etapa))).map((et) => (
                  <optgroup key={et} label={et}>
                    {depOptions.filter((d) => d.etapa === et && d.id !== task.id && !deps.includes(d.id)).map((d) => (
                      <option key={d.id} value={d.id}>{d.done ? "✓ " : ""}{d.title}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {depErr && <p className="text-red-300 text-[11px] mt-1">{depErr}</p>}
              <p className="text-[10px] text-slate-600 mt-1">Só avisa: mostra “Aguardando” até a outra ser concluída. Não trava a tarefa.</p>
            </div>
          </div>
        </div>

        {/* ─── DIREITA: andamento — log + comentários + composer ─── */}
        <div className="min-h-0 flex flex-col lg:border-l lg:border-[#1e2d45] lg:pl-5">
          <div className="flex items-center gap-2 mb-2 shrink-0">
            <div className="inline-flex rounded-lg border border-[#1e2d45] bg-[#0a0f1a] p-0.5">
              {([["feed", "Andamento"], ["tl", "Linha do tempo"]] as const).map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setRightTab(k)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold ${rightTab === k ? "bg-[#1e2d45] text-white" : "text-slate-400 hover:text-slate-200"}`}
                >
                  {k === "feed" ? <MessageSquare className="w-3 h-3" /> : <History className="w-3 h-3" />}
                  {l}
                </button>
              ))}
            </div>
            {rightTab === "feed" && <span className="text-slate-600 text-[10px]">o cliente vê, exceto 🔒</span>}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-3">
            {rightTab === "tl" ? (
              <TaskTimeline events={events} adjustments={adjustments} status={taskStatus} />
            ) : (<>
            {/* Para aprovar: a peça que está valendo, sempre no topo. Reprovada /
                com alteração sai daqui e fica no andamento com o pedido em cima. */}
            {(() => {
              const seen = new Set<string>();
              const atuais: { i: number; a: any }[] = [];
              comments.forEach((c: any, i: number) => {
                if (c.by === "client") return;
                for (const a of c.attachments ?? []) {
                  if (seen.has(a.id) || isRejected(a.status)) continue;
                  seen.add(a.id);
                  atuais.push({ i, a });
                }
              });
              const destaques = comments
                .map((c: any, i: number) => ({ c, i }))
                .filter(({ c }) => c.by !== "client" && c.hl && c.text?.trim());
              if (!atuais.length && !destaques.length) return null;
              atuais.sort((x, y) => fileCollator.compare(x.a.fileName, y.a.fileName));
              const rejeitadas = comments.reduce(
                (n: number, c: any) => n + (c.by === "client" ? 0 : (c.attachments ?? []).filter((a: any) => isRejected(a.status)).length), 0);
              return (
                <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/[0.04] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-indigo-200">📌 Para aprovar ({atuais.length + destaques.length})</span>
                    {rejeitadas > 0 && (
                      <span className="text-[10px] text-orange-300/80">{rejeitadas} com alteração ↓ no andamento</span>
                    )}
                  </div>
                  {destaques.map(({ c, i }) => (
                    <div key={`hl-${i}`} className="rounded-md border border-indigo-400/30 bg-[#0f1729] px-2.5 py-2">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-indigo-300 flex items-center gap-1.5 flex-wrap">
                          Texto em destaque{c.vis === false ? " · 🔒 interno" : ""}
                          {c.hs && c.hs !== "nova" && (
                            <span className={`normal-case tracking-normal inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-semibold ${ATTACH_STATUS_META[c.hs as AttachStatus]?.cls ?? ""}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${ATTACH_STATUS_META[c.hs as AttachStatus]?.dot ?? ""}`} />
                              {ATTACH_STATUS_META[c.hs as AttachStatus]?.label}
                            </span>
                          )}
                        </span>
                        <button
                          onClick={() => persistComments(comments.map((x, idx) => (idx === i ? { ...x, hl: false } : x)))}
                          className="text-[10px] font-semibold text-slate-500 hover:text-white"
                          title="Tirar do destaque"
                        >
                          tirar destaque
                        </button>
                      </div>
                      {c.hs === "alteracao" && c.hn && (
                        <div className="mb-1.5 rounded-md border border-orange-500/40 bg-orange-500/15 px-2 py-1 text-[12px] text-orange-100">
                          <span className="text-[10px] font-bold uppercase tracking-wide opacity-80">✎ Cliente pediu: </span>{c.hn}
                        </div>
                      )}
                      <RichMessageBody text={c.text} className="text-[13px] text-slate-200 leading-relaxed" linkClassName="text-indigo-300 underline break-all" />
                    </div>
                  ))}
                  {atuais.map(({ i, a }) => (
                    <CommentAttachmentCard
                      key={a.id}
                      a={a}
                      libraryClientId={clientId}
                      replacesName={a.rep ? attNameOf(a.rep) : null}
                      onUpdate={(patch) => updateAttachment(i, a.id, patch)}
                      onRemove={() => removeAttachmentFromComment(i, a.id)}
                    />
                  ))}
                </div>
              );
            })()}

            {/* Log da tarefa — compacto */}
            <div className="text-[11px] text-slate-500 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 space-y-0.5">
              <div>Aberta em <span className="text-slate-300 tabular-nums">{fmt(task.createdAt)}</span></div>
              <div>Última atualização <span className="text-slate-300 tabular-nums">{fmt(task.updatedAt)}</span></div>
            </div>

            {/* Feed: comentários + ações (status, prazo, arquivos, aprovação),
                em ordem cronológica. */}
            {(() => {
              const idsEmComentario = new Set(
                comments.flatMap((c: any) => (c.attachments ?? []).map((a: any) => a.id)),
              );
              type Item =
                | { kind: "c"; at: string; i: number }
                | { kind: "e"; at: string; e: TaskEvent; d: { icon: string; text: string; dot?: string } };
              const itens: Item[] = [
                ...comments.map((c, i) => ({ kind: "c" as const, at: c.at, i })),
                ...events.flatMap((e) => {
                  // Arquivo que já aparece como card no andamento não repete como linha.
                  if (e.type === "FILE" && e.fromText && idsEmComentario.has(e.fromText)) return [];
                  const d = describeEvent(e);
                  return d ? [{ kind: "e" as const, at: e.createdAt, e, d }] : [];
                }),
              ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());

              if (itens.length === 0) {
                return <p className="text-[11px] text-slate-600 mb-2">Nenhuma atualização ainda.</p>;
              }
              return (
                <div className="flex flex-col gap-2 mb-2">
                  {itens.map((it) => {
                    if (it.kind === "e") {
                      return (
                        <div key={`e-${it.e.id}`} className="flex items-start gap-2 px-1 text-[11px] text-slate-500 leading-snug">
                          <span className="w-4 text-center shrink-0">{it.d.icon}</span>
                          <span className="flex-1 min-w-0">
                            <span className="text-slate-300 font-medium">{it.e.byClient ? "Cliente" : it.e.authorName ?? "Sistema"}</span>{" "}
                            {it.d.dot && <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1 align-middle ${it.d.dot}`} />}
                            <span className="break-words">{it.d.text}</span>
                          </span>
                          <span className="text-[10px] text-slate-600 tabular-nums shrink-0">{formatBrazilDateTime(it.e.createdAt)}</span>
                        </div>
                      );
                    }
                    const i = it.i;
                    const c = comments[i];
                    const fromClient = (c as any).by === "client";
                    const internal = (c as any).vis === false;
                    const destacada = !fromClient && (c as any).hl === true;
                    const kind: CommentKind = fromClient ? "cliente" : destacada ? "aprovar" : internal ? "interno" : "visivel";
                    const K = COMMENT_KIND[kind];
                    const meta = c as unknown as { hs?: AttachStatus; au?: string };
                    const setCm = (patch: Record<string, unknown>) => persistComments(comments.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));
                    return (
                      <div key={i} className={`flex rounded-lg border border-l-[3px] ${K.box}`}>
                        <div className="flex-1 min-w-0 px-3 py-2">
                        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                          <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-bold ${K.chip}`}>{K.label}</span>
                          {destacada && meta.hs && meta.hs !== "nova" && (
                            <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-semibold ${ATTACH_STATUS_META[meta.hs]?.cls ?? ""}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${ATTACH_STATUS_META[meta.hs]?.dot ?? ""}`} />
                              {ATTACH_STATUS_META[meta.hs]?.label}
                            </span>
                          )}
                          {!fromClient && meta.au && <span className="text-[11px] text-slate-400 truncate">{meta.au}</span>}
                          <span className="ml-auto text-[10px] text-slate-500 tabular-nums" title={c.ed ? `Editado em ${formatBrazilDateTime(c.ed)}` : undefined}>
                            {formatBrazilDateTime(c.at)}{c.ed ? " · editado" : ""}
                          </span>
                        </div>
                        {editCm?.i === i ? (
                          <div>
                            <FormatToolbar textareaRef={editCmRef} value={editCm.text} onChange={(v) => setEditCm({ i, text: v })} className="mb-1" />
                            <textarea
                              ref={editCmRef}
                              autoFocus
                              value={editCm.text}
                              onChange={(e) => setEditCm({ i, text: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") { e.preventDefault(); setEditCm(null); return; }
                                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void saveEditedComment(); return; }
                                formatKeyDown(e, editCm.text, (v) => setEditCm({ i, text: v }), { listOnEnter: true });
                              }}
                              rows={Math.min(12, Math.max(3, editCm.text.split("\n").length + 1))}
                              aria-label="Texto do comentário"
                              className="w-full bg-[#080b12] border border-indigo-500/60 rounded-lg px-2.5 py-2 text-[13px] text-white leading-relaxed focus:outline-none resize-y"
                            />
                            <div className="flex items-center justify-end gap-2 mt-1.5">
                              <span className="text-[10px] text-slate-600 mr-auto">⌘/Ctrl+Enter salva · Esc cancela{c.cid ? " · atualiza no ClickUp também" : ""}</span>
                              <button onClick={() => setEditCm(null)} className="text-[11px] px-2 py-1 rounded text-slate-400 hover:text-white">Cancelar</button>
                              <button onClick={() => void saveEditedComment()} className="text-[11px] px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium">Salvar</button>
                            </div>
                          </div>
                        ) : c.text && (
                          <LongText long={c.text.length > 1200 || c.text.split("\n").length > 18}>
                            <RichMessageBody
                              text={c.text}
                              className="text-[13px] text-slate-200 leading-relaxed"
                              linkClassName={K.link}
                            />
                          </LongText>
                        )}
                        {/* Anexos do comentário (snapshot no JSON — binário no MinIO).
                            Cada um tem status (nova/aguardando/alteração/aprovada/reprovada)
                            + nota opcional. Só editável se o autor foi a equipe. */}
                        {/* Imagem que está valendo mora no "Para aprovar" lá em cima —
                            aqui vira só uma linha. Reprovada fica inteira, com o pedido. */}
                        {!!(c as any).attachments?.length && (
                          <div className={`space-y-1.5 ${c.text ? "mt-2" : ""}`}>
                            {((c as any).attachments as any[]).map((a) =>
                              fromClient || isRejected(a.status) ? (
                                <CommentAttachmentCard
                                  key={a.id}
                                  a={a}
                                  editable={!fromClient}
                                  libraryClientId={clientId}
                                  replacesName={a.rep ? attNameOf(a.rep) : null}
                                  // Já tem versão nova? Não oferece de novo.
                                  onNewVersion={hasNewVersion(a.id) ? undefined : (f) => uploadNewVersion(a.id, f)}
                                  driveVersion={driveOn && !hasNewVersion(a.id) ? driveVersionFor(a.id) : undefined}
                                  onUpdate={(patch) => updateAttachment(i, a.id, patch)}
                                  onRemove={() => removeAttachmentFromComment(i, a.id)}
                                />
                              ) : (
                                <div key={a.id} className="flex items-center gap-1.5 text-[11px] text-slate-400">
                                  <span>📎</span>
                                  <span className="truncate">{a.fileName}</span>
                                  <span className="text-slate-600 shrink-0">· em Para aprovar ↑</span>
                                </div>
                              ),
                            )}
                          </div>
                        )}
                        {/* Links do comentário — mesma UI dos Links da tarefa */}
                        {!!(c as any).links?.length && (
                          <div className={`space-y-1 ${c.text || (c as any).attachments?.length ? "mt-2" : ""}`}>
                            {((c as any).links as { url: string; title?: string }[]).map((l, li) => (
                              <div key={li} className="flex items-center gap-2 text-xs bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2.5 py-1.5">
                                <Link2 className="w-3 h-3 text-slate-500 shrink-0" />
                                <a
                                  href={l.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-indigo-300 hover:underline truncate flex-1"
                                  title={l.url}
                                >
                                  {l.title || l.url}
                                </a>
                              </div>
                            ))}
                          </div>
                        )}
                        </div>
                        {/* Trilho de ações: sempre à vista, com o que cada botão FAZ agora. */}
                        <div className="flex flex-col items-stretch gap-0.5 p-1 border-l border-white/5 shrink-0 w-[52px]">
                          {!fromClient && (
                            <RailBtn
                              icon={internal ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                              label={internal ? "mostrar" : "ocultar"}
                              title={internal ? "Mostrar ao cliente (hoje só a equipe vê)" : "Deixar só pra equipe (o cliente para de ver)"}
                              tone={internal ? "emerald" : "slate"}
                              onClick={() => setCm({ vis: internal ? true : false, ...(internal ? {} : { hl: false }) })}
                            />
                          )}
                          {!fromClient && !!c.text?.trim() && (
                            <RailBtn
                              icon={<Pin className="w-3.5 h-3.5" />}
                              label={destacada ? "tirar" : "aprovar"}
                              title={destacada ? "Tirar de “Para aprovar”" : "Pedir aprovação deste texto (legenda, roteiro…) — vai pro “Para aprovar” e pro link do cliente"}
                              tone="indigo"
                              active={destacada}
                              onClick={() => setCm(destacada ? { hl: false } : { hl: true, vis: true })}
                            />
                          )}
                          {!fromClient && editCm?.i !== i && (
                            <RailBtn icon={<Pencil className="w-3.5 h-3.5" />} label="editar" title="Editar o texto" tone="slate" onClick={() => setEditCm({ i, text: c.text ?? "" })} />
                          )}
                          <RailBtn
                            icon={<Trash2 className="w-3.5 h-3.5" />}
                            label="apagar"
                            title="Apagar este comentário"
                            tone="rose"
                            onClick={() => { if (confirm("Apagar este comentário?" + (c.cid ? " Ele sai do ClickUp também." : ""))) void persistComments(comments.filter((_, idx) => idx !== i)); }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
            </>)}
          </div>

          {/* Composer fixo no rodapé da coluna */}
          <div className="shrink-0 pt-2 mt-2 border-t border-[#1e2d45]">
            {/* Preview do que vai junto no comentário (anexos + links) — some ao publicar */}
            {(draftAttachments.length > 0 || draftLinks.length > 0 || uploadingDraft.length > 0) && (
              <div className="mb-1.5 space-y-1">
                {uploadingDraft.map((u) => (
                  <div key={u.key} className="flex items-center gap-2 text-[11px] bg-[#0a0f1a] border border-[#1e2d45] rounded px-2 py-1">
                    <span className={`truncate flex-1 ${u.error ? "text-red-400" : "text-slate-400"}`}>📎 {u.name}</span>
                    {u.error ? (
                      <button type="button" onClick={() => setUploadingDraft((l) => l.filter((x) => x.key !== u.key))} className="text-slate-500 hover:text-slate-300">×</button>
                    ) : (
                      <span className="text-slate-600">{u.pct}%</span>
                    )}
                  </div>
                ))}
                {draftAttachments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {draftAttachments.map((a) => (
                      <div key={a.id} className="flex items-center gap-1.5 bg-indigo-500/10 border border-indigo-500/30 rounded px-2 py-1 text-[11px] text-indigo-200 max-w-full">
                        <span className="text-[10px]">📎</span>
                        <span className="truncate max-w-[180px]" title={a.fileName}>{a.fileName}</span>
                        <button
                          type="button"
                          onClick={() => setDraftAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                          className="text-indigo-300 hover:text-red-400 leading-none"
                          title="Remover"
                        >×</button>
                      </div>
                    ))}
                  </div>
                )}
                {draftLinks.length > 0 && (
                  <div className="space-y-1">
                    {draftLinks.map((l, i) => (
                      <div key={i} className="flex items-center gap-1.5 bg-indigo-500/10 border border-indigo-500/30 rounded px-2 py-1 text-[11px] text-indigo-200">
                        <Link2 className="w-3 h-3 shrink-0" />
                        <span className="truncate flex-1" title={l.url}>{l.title || l.url}</span>
                        <button
                          type="button"
                          onClick={() => setDraftLinks((prev) => prev.filter((_, idx) => idx !== i))}
                          className="text-indigo-300 hover:text-red-400 leading-none"
                          title="Remover"
                        >×</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Mini-form pra adicionar link — só aparece quando clica no 🔗 */}
            {linkFormOpen && (
              <div className="mb-1.5 space-y-1 bg-[#0a0f1a] border border-indigo-500/30 rounded p-2">
                <input
                  autoFocus
                  value={linkFormUrl}
                  onChange={(e) => setLinkFormUrl(e.target.value)}
                  placeholder="https://…"
                  className={inCls + " !py-1 !text-[12px]"}
                />
                <input
                  value={linkFormTitle}
                  onChange={(e) => setLinkFormTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addDraftLink(); } }}
                  placeholder="Título (opcional)"
                  className={inCls + " !py-1 !text-[12px]"}
                />
                <div className="flex gap-1.5">
                  <button type="button" onClick={addDraftLink} className="flex-1 px-2 py-1 rounded bg-indigo-600/80 hover:bg-indigo-500 text-white text-[11px] font-medium">Adicionar</button>
                  <button type="button" onClick={() => { setLinkFormOpen(false); setLinkFormUrl(""); setLinkFormTitle(""); }} className="px-2 py-1 text-slate-500 hover:text-white text-[11px]">Cancelar</button>
                </div>
              </div>
            )}

            {/* Quem vai ver + formatação, antes de escrever. */}
            <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
              <div className="inline-flex rounded-md border border-[#1e2d45] bg-[#0a0f1a] p-0.5" role="radiogroup" aria-label="Quem vê este andamento">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!commentInternal}
                  onClick={() => setCommentInternal(false)}
                  className={`px-2 py-0.5 rounded text-[11px] font-semibold ${!commentInternal ? "bg-emerald-500/15 text-emerald-300" : "text-slate-500 hover:text-slate-300"}`}
                >
                  👁 Cliente vê
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={commentInternal}
                  onClick={() => setCommentInternal(true)}
                  className={`px-2 py-0.5 rounded text-[11px] font-semibold ${commentInternal ? "bg-slate-500/20 text-slate-200" : "text-slate-500 hover:text-slate-300"}`}
                >
                  🔒 Só a equipe
                </button>
              </div>
              <FormatToolbar textareaRef={composerRef} value={newComment} onChange={setNewComment} compact />
            </div>
            <div className="flex gap-1.5">
              <textarea
                ref={composerRef}
                value={newComment}
                onChange={(e) => setNewComment(e.target.value)}
                onKeyDown={(e) => {
                  // Shift+Enter numa linha de lista continua a lista; ⌘/Ctrl+B negrito.
                  if (formatKeyDown(e, newComment, setNewComment, { listOnEnter: false })) return;
                  // Enter envia; Shift+Enter quebra linha (padrão WhatsApp/Slack).
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); addComment(); }
                }}
                rows={2}
                placeholder={commentInternal ? "Nota interna (o cliente não vê)…" : "O que avançou? Ex.: Artes enviadas pra aprovação…"}
                className={`${inCls} flex-1 resize-y min-h-[2.25rem] border-l-[3px] ${commentInternal ? "!border-l-slate-500" : "!border-l-emerald-500/70"}`}
              />
              <div className="flex flex-col gap-1 self-stretch">
                <button
                  type="button"
                  onClick={() => commentFileInputRef.current?.click()}
                  className="flex-1 px-2 rounded-md bg-[#0a0f1a] border border-[#1e2d45] text-slate-400 hover:text-indigo-300 hover:border-indigo-500/40 text-xs flex items-center justify-center transition-colors"
                  title="Anexar arquivo a este andamento"
                >
                  📎
                </button>
                <button
                  type="button"
                  onClick={() => setLinkFormOpen(true)}
                  className="flex-1 px-2 rounded-md bg-[#0a0f1a] border border-[#1e2d45] text-slate-400 hover:text-indigo-300 hover:border-indigo-500/40 text-xs flex items-center justify-center transition-colors"
                  title="Anexar link a este andamento"
                >
                  <Link2 className="w-3 h-3" />
                </button>
              </div>
              <button type="button" onClick={addComment} className="px-2 rounded-md bg-indigo-600/80 hover:bg-indigo-500 text-white text-xs flex items-center self-stretch" title="Publicar andamento (Enter)">
                <Plus className="w-3.5 h-3.5" />
              </button>
              <input
                ref={commentFileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => { void pickCommentFiles(e.target.files); e.target.value = ""; }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 mt-1.5 flex-wrap">
              <span className="text-slate-600 text-[10px] hidden md:inline">
                Enter publica · Shift+Enter quebra linha
              </span>
              <div className="flex gap-2">
                <button onClick={save} disabled={saving} className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium">{saving ? "Salvando…" : "Salvar e fechar"}</button>
                <button onClick={onClose} className="px-3 py-1.5 rounded-md text-slate-400 hover:text-white text-xs">Fechar</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// Tipo do bloco no andamento — a borda da esquerda diz de longe quem vê e o
// que falta: âmbar = cliente escreveu, índigo = pede aprovação do cliente,
// verde = cliente vê, cinza tracejado = só a equipe.
type CommentKind = "cliente" | "aprovar" | "visivel" | "interno";
const COMMENT_KIND: Record<CommentKind, { box: string; chip: string; label: string; link: string }> = {
  cliente: {
    box:   "border-amber-500/30 border-l-amber-400 bg-amber-500/[0.06]",
    chip:  "bg-amber-500/15 text-amber-200 border-amber-500/30",
    label: "💬 Cliente escreveu",
    link:  "text-amber-200 hover:text-amber-100 underline decoration-amber-400/40 break-all",
  },
  aprovar: {
    box:   "border-indigo-400/40 border-l-indigo-400 bg-indigo-500/[0.07]",
    chip:  "bg-indigo-500/15 text-indigo-200 border-indigo-400/40",
    label: "📌 Pede aprovação do cliente",
    link:  "text-indigo-300 hover:text-indigo-200 underline decoration-indigo-400/40 break-all",
  },
  visivel: {
    box:   "border-[#1e2d45] border-l-emerald-500/70 bg-[#0f1729]",
    chip:  "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
    label: "👁 Cliente vê",
    link:  "text-indigo-300 hover:text-indigo-200 underline decoration-indigo-400/40 break-all",
  },
  interno: {
    box:   "border-slate-700/80 border-l-slate-500 bg-[#0b0f18]",
    chip:  "bg-slate-500/10 text-slate-300 border-slate-600",
    label: "🔒 Só a equipe vê",
    link:  "text-slate-300 hover:text-white underline decoration-slate-500 break-all",
  },
};

const RAIL_TONE: Record<"slate" | "emerald" | "indigo" | "rose", { idle: string; active: string }> = {
  slate:   { idle: "text-slate-400 hover:text-white hover:bg-white/5",           active: "text-white bg-white/10" },
  emerald: { idle: "text-emerald-300/80 hover:text-emerald-200 hover:bg-emerald-500/10", active: "text-emerald-200 bg-emerald-500/15" },
  indigo:  { idle: "text-slate-400 hover:text-indigo-200 hover:bg-indigo-500/10", active: "text-indigo-100 bg-indigo-500/25" },
  rose:    { idle: "text-slate-500 hover:text-rose-300 hover:bg-rose-500/10",     active: "text-rose-200 bg-rose-500/15" },
};

/** Texto longo no andamento: mostra o começo com "ver mais" — o texto inteiro está salvo. */
function LongText({ long, children }: { long: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!long) return <>{children}</>;
  return (
    <div>
      <div className={open ? "" : "max-h-72 overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]"}>{children}</div>
      <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 text-[11px] font-semibold text-indigo-300 hover:text-indigo-200">
        {open ? "ver menos ▲" : "ver o texto todo ▼"}
      </button>
    </div>
  );
}

/** Botão do trilho de ações do comentário: ícone + o que ele faz, legível. */
function RailBtn({ icon, label, title, tone, active = false, onClick }: {
  icon: React.ReactNode; label: string; title: string; tone: keyof typeof RAIL_TONE; active?: boolean; onClick: () => void;
}) {
  const t = RAIL_TONE[tone];
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={active || undefined}
      className={`flex flex-col items-center justify-center gap-0.5 rounded-md py-1 transition-colors ${active ? t.active : t.idle}`}
    >
      {icon}
      <span className="text-[9px] font-semibold leading-none">{label}</span>
    </button>
  );
}

/**
 * Card de tarefas do projeto: lista as tarefas internas do LeadHub e permite
 * criar uma nova — interna (LeadHub) ou direto no ClickUp (lista do projeto).
 */
function ProjectTasksCard({
  projectId, availableUsers, internalTasks, companyTags = [], hasClickup, serviceSteps, clientId = null, clientName = "", hasApprovalGroup = false,
  chamados = [], companyFlows = [],
}: {
  projectId: string;
  /** Fluxos de status da empresa — pra trocar o de uma etapa. */
  companyFlows?: { id: string; name: string }[];
  /** Chamados do projeto — os ligados a uma etapa aparecem dentro dela. */
  chamados?: Chamado[];
  /** Nome do cliente (ou do projeto, se não tem cliente) — início do caminho no modal da tarefa. */
  clientName?: string;
  /** Etiquetas já usadas nas tarefas da empresa (sugestão ao etiquetar). */
  companyTags?: string[];
  hasApprovalGroup?: boolean;
  /** Cliente do projeto — habilita "Guardar em Arquivos" nos anexos das tarefas. */
  clientId?: string | null;
  availableUsers: { id: string; name: string }[];
  internalTasks: InternalTask[];
  hasClickup: boolean;
  serviceSteps: { id: string; name: string; order: number; taskCount: number; doneCount: number; completedAt?: string | null; flow?: Flow | null; taskFlowId?: string | null; driveFolderName?: string | null }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // "+ Etapa" direto na lista — antes só dava pelo ⚙ Configurar projeto.
  const [stageOpen, setStageOpen] = useState(false);
  const [stageName, setStageName] = useState("");
  const [stageBusy, setStageBusy] = useState(false);
  const [stageErr, setStageErr] = useState<string | null>(null);
  async function createStage() {
    const name = stageName.trim();
    if (!name || stageBusy) return;
    setStageBusy(true);
    setStageErr(null);
    const res = await fetch(`/api/projetos/${projectId}/servicos`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ name }),
    }).catch(() => null);
    setStageBusy(false);
    if (!res?.ok) {
      const d = await res?.json().catch(() => ({}));
      setStageErr(d?.error ?? "Não foi possível criar a etapa.");
      return;
    }
    setStageName("");
    setStageOpen(false);
    router.refresh();
  }
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    destino: hasClickup ? "clickup" : "interna",
    title: "", description: "", stage: "", projectServiceId: "", priority: "MEDIUM", startDate: "", dueDate: "", assigneeId: "", tags: "",
  });
  const [editingId, setEditingId] = useState<string | null>(null);

  // Seleção em massa — mudar serviço/etapa de várias tarefas de uma vez.
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkSvc, setBulkSvc] = useState("");
  const [bulkStage, setBulkStage] = useState("");
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkTag, setBulkTag] = useState("");
  const [tagFilter, setTagFilter] = useState(""); // "" = todas as etiquetas
  const [taskFilter, setTaskFilter] = useState<"inbox" | "all" | "doing" | "done">("all");
  const [showDone, setShowDone] = useState(false);            // concluídas escondidas por padrão
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set()); // etapas fechadas

  // "A organizar": vieram do ClickUp e ainda não caíram numa etapa. Viram a
  // primeira aba — antes eram um card separado que repetia as mesmas tarefas.
  const toInboxRow = (t: InternalTask) => ({
    id: t.id, title: t.title, done: t.done,
    visibleToClient: t.visibleToClient, clickupTaskId: t.clickupTaskId,
    parentClickupTaskId: t.parentClickupTaskId,
    subtarefasTotal: t.subtarefasTotal,
  });
  const inboxTasks   = internalTasks.filter((t) => t.clickupTaskId && !t.projectServiceId && !t.ignored).map(toInboxRow);
  const ignoredTasks = internalTasks.filter((t) => t.ignored).map(toInboxRow);
  const [taskQuery, setTaskQuery] = useState("");

  function toggleSelect(taskId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId); else next.add(taskId);
      return next;
    });
  }
  function exitSelectMode() {
    setSelectMode(false);
    setSelected(new Set());
    setBulkSvc("");
    setBulkStage("");
  }
  async function applyBulk() {
    if (selected.size === 0) return;
    const usesServices = serviceSteps.length > 0;
    if (usesServices ? bulkSvc === "" : bulkStage.trim() === "") return;
    setBulkSaving(true);
    const res = await fetch(`/api/projetos/${projectId}/tasks/bulk`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({
        taskIds: Array.from(selected),
        ...(usesServices ? { projectServiceId: bulkSvc || null } : { stage: bulkStage.trim() || null }),
      }),
    });
    setBulkSaving(false);
    if (res.ok) { exitSelectMode(); router.refresh(); }
  }

  // Fecha o modal e atualiza a lista. Como os campos salvam sozinhos no blur,
  // fechar pelo X/Esc/fundo também precisa refletir as mudanças na lista.
  function closeTaskModal() {
    setEditingId(null);
    router.refresh();
  }

  // Link direto pra uma tarefa (?tarefa=<id>) — o assistente/Claude devolve esse link.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("tarefa");
    if (id && internalTasks.some((x) => x.id === id)) setEditingId(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!editingId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeTaskModal(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingId]);

  // Etapas já usadas neste projeto — vira sugestão (datalist) pra reaproveitar rótulos.
  const knownStages = Array.from(
    new Set(internalTasks.map((t) => t.stage).filter((s): s is string => !!s && !!s.trim())),
  );

  // Etiquetas: as deste projeto (filtro) e as da empresa toda (sugestão).
  const projectTags = Array.from(
    new Map(internalTasks.filter((t) => !t.ignored).flatMap((t) => t.tags).map((t) => [t.toLowerCase(), t])).values(),
  ).sort((a, b) => a.localeCompare(b, "pt-BR"));
  const tagSuggestions = Array.from(
    new Map([...companyTags, ...projectTags].map((t) => [t.toLowerCase(), t])).values(),
  ).sort((a, b) => a.localeCompare(b, "pt-BR"));

  // Dependências: opções (todas as tarefas do projeto, por etapa) e as pendentes de cada uma.
  const etapaDe = (t: InternalTask) =>
    serviceSteps.find((s) => s.id === t.projectServiceId)?.name ?? t.stage ?? "Sem etapa";
  const depOptions: DepOption[] = internalTasks
    .filter((t) => !t.ignored)
    .map((t) => ({ id: t.id, title: t.title, done: t.done, etapa: etapaDe(t) }));
  const taskById = new Map(internalTasks.map((t) => [t.id, t]));
  const pendentesDe = (t: InternalTask) =>
    t.dependsOnIds.map((id) => taskById.get(id)).filter((d): d is InternalTask => !!d && !d.done && !d.ignored);

  // Edição em linha (título/prazo) sem abrir a tarefa.
  // Salva só no blur (Enter = blur); Esc marca o campo como cancelado antes do
  // blur. Assim cada edição grava uma vez só.
  const [inline, setInline] = useState<{ id: string; field: "title" | "dueDate"; value: string } | null>(null);
  const inlineKeys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
    if (e.key === "Escape") { e.currentTarget.dataset.cancel = "1"; e.currentTarget.blur(); }
  };
  const inlineBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    if (e.currentTarget.dataset.cancel) { setInline(null); return; }
    void saveInline(inline);
  };
  async function saveInline(cur: typeof inline) {
    if (!cur) return;
    const t = taskById.get(cur.id);
    setInline(null);
    if (!t) return;
    let body: Record<string, unknown> | null = null;
    if (cur.field === "title") {
      const v = cur.value.trim();
      if (v && v !== t.title) body = { title: v };
    } else {
      const antes = toDateInputValue(t.dueDate);
      if (cur.value !== antes && (!cur.value || Number(cur.value.slice(0, 4)) >= 2000)) {
        body = { dueDate: fromDateInputValue(cur.value) };
      }
    }
    if (!body) return;
    await fetch(`/api/projetos/${projectId}/tasks/${t.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(body),
    }).catch(() => null);
    router.refresh();
  }

  // Concluir / reabrir etapa. Concluída sai de "Tudo/Em andamento" e vai pra
  // aba "Concluído". "Agora não" na sugestão só esconde nesta visita.
  const [etapaSemSugestao, setEtapaSemSugestao] = useState<Set<string>>(new Set());
  const [etapaBusy, setEtapaBusy] = useState<string | null>(null);
  // Etapa com a janela "Artes do Google Drive" aberta.
  const [driveStepId, setDriveStepId] = useState<string | null>(null);
  async function setEtapaConcluida(stepId: string, completed: boolean, abertas = 0) {
    if (completed && abertas > 0 && !confirm(`Esta etapa ainda tem ${abertas} tarefa(s) aberta(s). Concluir mesmo assim? Elas vão junto pra aba Concluído.`)) return;
    setEtapaBusy(stepId);
    await fetch(`/api/projetos/${projectId}/servicos/${stepId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ completed }),
    }).catch(() => null);
    setEtapaBusy(null);
    router.refresh();
  }

  // Troca o fluxo de status de UMA etapa (null = volta pro do serviço).
  async function setEtapaFlow(stepId: string, taskFlowId: string | null) {
    setEtapaBusy(stepId);
    await fetch(`/api/projetos/${projectId}/servicos/${stepId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ taskFlowId }),
    }).catch(() => null);
    setEtapaBusy(null);
    router.refresh();
  }

  // Etiqueta em massa: soma (ou tira) sem mexer nas outras etiquetas de cada tarefa.
  async function applyBulkTag(mode: "add" | "remove") {
    const tags = normalizeTags(bulkTag);
    if (selected.size === 0 || tags.length === 0) return;
    setBulkSaving(true);
    const res = await fetch(`/api/projetos/${projectId}/tasks/bulk`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ taskIds: Array.from(selected), ...(mode === "add" ? { addTags: tags } : { removeTags: tags }) }),
    }).catch(() => null);
    setBulkSaving(false);
    if (res?.ok) { setBulkTag(""); exitSelectMode(); router.refresh(); }
  }

  async function create() {
    if (!form.title.trim()) { setError("Título é obrigatório."); return; }
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/projetos/${projectId}/tasks`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        destino:     form.destino,
        title:       form.title.trim(),
        description: form.description.trim() || null,
        stage:       form.destino === "interna" ? (form.stage.trim() || null) : null,
        projectServiceId: form.destino === "interna" ? (form.projectServiceId || null) : null,
        priority:    form.priority,
        startDate:   fromDateInputValue(form.startDate),
        dueDate:     fromDateInputValue(form.dueDate),
        assigneeId:  form.destino === "interna" ? (form.assigneeId || null) : null,
        tags:        normalizeTags(form.tags),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error ?? "Falha ao criar tarefa");
      return;
    }
    setForm({ destino: hasClickup ? "clickup" : "interna", title: "", description: "", stage: "", projectServiceId: "", priority: "MEDIUM", startDate: "", dueDate: "", assigneeId: "", tags: "" });
    setOpen(false);
    router.refresh();
  }

  async function toggleDone(t: InternalTask) {
    await fetch(`/api/projetos/${projectId}/tasks/${t.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ done: !t.done }),
    });
    router.refresh();
  }

  async function setFlowStatus(t: InternalTask, flowStatus: string) {
    await fetch(`/api/projetos/${projectId}/tasks/${t.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ flowStatus }),
    }).catch(() => {});
    router.refresh();
  }

  async function setStatus(t: InternalTask, status: string) {
    await fetch(`/api/projetos/${projectId}/tasks/${t.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ status }),
    }).catch(() => {});
    router.refresh();
  }

  async function saveStage(t: InternalTask, stage: string) {
    await fetch(`/api/projetos/${projectId}/tasks/${t.id}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ stage: stage.trim() || null }),
    });
    router.refresh();
  }

  async function remove(t: InternalTask) {
    if (!confirm(`Excluir a tarefa "${t.title}"?`)) return;
    await fetch(`/api/projetos/${projectId}/tasks/${t.id}`, { method: "DELETE" });
    router.refresh();
  }

  return (
    <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl overflow-hidden">
      <datalist id="etapas-list">
        {knownStages.map((s) => <option key={s} value={s} />)}
      </datalist>
      <datalist id="tags-list">
        {tagSuggestions.map((s) => <option key={s} value={s} />)}
      </datalist>
      <div className="px-5 py-4 border-b border-[#1e2d45] flex items-center justify-between">
        <div>
          <h3 className="text-white font-semibold text-sm">✅ Tarefas do projeto</h3>
          <p className="text-slate-500 text-xs mt-0.5">Tarefas internas (GoHub) e tarefas criadas no ClickUp.</p>
        </div>
        <div className="flex items-center gap-2">
          {internalTasks.length > 0 && (
            <button
              onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
              className={`text-xs px-3 py-1.5 rounded-lg font-medium border ${selectMode ? "border-indigo-500 text-indigo-300 bg-indigo-500/10" : "border-[#1e2d45] text-slate-400 hover:text-white"}`}
            >
              {selectMode ? "Cancelar seleção" : "☑ Selecionar"}
            </button>
          )}
          {stageOpen ? (
            <div className="flex items-center gap-1">
              <input
                autoFocus
                value={stageName}
                onChange={(e) => setStageName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); createStage(); }
                  if (e.key === "Escape") { setStageOpen(false); setStageName(""); setStageErr(null); }
                }}
                placeholder="Nome da etapa · Enter"
                disabled={stageBusy}
                className="w-52 bg-[#080b12] border border-indigo-500/60 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-400"
              />
              <button
                onClick={createStage}
                disabled={stageBusy || !stageName.trim()}
                className="text-xs px-2.5 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 font-medium disabled:opacity-40"
              >
                {stageBusy ? "…" : "Criar"}
              </button>
              <button
                onClick={() => { setStageOpen(false); setStageName(""); setStageErr(null); }}
                className="text-slate-500 hover:text-white px-1"
                aria-label="Cancelar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => setStageOpen(true)}
              className="text-xs px-3 py-1.5 rounded-lg font-medium border border-[#1e2d45] text-slate-300 hover:text-white hover:border-indigo-500/60"
            >
              + Etapa
            </button>
          )}
          <button
            onClick={() => setOpen((v) => !v)}
            className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
          >
            {open ? "Fechar" : "+ Nova tarefa"}
          </button>
        </div>
      </div>
      {stageErr && <p className="px-5 pt-2 text-red-400 text-xs">{stageErr}</p>}

      {/* Barra de ação em massa */}
      {selectMode && (
        <div className="px-5 py-3 border-b border-[#1e2d45] bg-[#080b12] flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-400 font-medium">{selected.size} selecionada{selected.size === 1 ? "" : "s"}</span>
          <span className="text-slate-600 text-xs">→ mudar {serviceSteps.length > 0 ? "serviço/etapa" : "etapa"}:</span>
          {serviceSteps.length > 0 ? (
            <select
              value={bulkSvc}
              onChange={(e) => setBulkSvc(e.target.value)}
              className="bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
            >
              <option value="">— escolher —</option>
              <option value="__none__" disabled>──────</option>
              {serviceSteps.map((s, i) => <option key={s.id} value={s.id}>{String(i + 1).padStart(2, "0")} · {s.name}</option>)}
            </select>
          ) : (
            <input
              list="etapas-list"
              value={bulkStage}
              onChange={(e) => setBulkStage(e.target.value)}
              placeholder="Etapa (ex.: Diagnóstico)"
              className="bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
            />
          )}
          <button
            onClick={applyBulk}
            disabled={bulkSaving || selected.size === 0 || (serviceSteps.length > 0 ? bulkSvc === "" : bulkStage.trim() === "")}
            className="text-xs px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-40"
          >
            {bulkSaving ? "Aplicando..." : `Aplicar a ${selected.size}`}
          </button>
          <span className="w-px h-5 bg-[#1e2d45] mx-1" />
          <span className="text-slate-600 text-xs">etiqueta:</span>
          <input
            list="tags-list"
            value={bulkTag}
            onChange={(e) => setBulkTag(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyBulkTag("add"); } }}
            placeholder="Ex.: Reels"
            maxLength={TAG_MAX}
            className="w-32 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
          />
          <button
            onClick={() => applyBulkTag("add")}
            disabled={bulkSaving || selected.size === 0 || !bulkTag.trim()}
            className="text-xs px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40"
            title="Soma a etiqueta nas tarefas selecionadas (as outras etiquetas ficam)"
          >
            + Etiquetar
          </button>
          <button
            onClick={() => applyBulkTag("remove")}
            disabled={bulkSaving || selected.size === 0 || !bulkTag.trim()}
            className="text-xs px-2 py-1.5 rounded-lg border border-[#1e2d45] text-slate-400 hover:text-white disabled:opacity-40"
            title="Tira essa etiqueta das tarefas selecionadas"
          >
            Tirar
          </button>
          {selected.size > 0 && (
            <button onClick={() => setSelected(new Set())} className="text-xs text-slate-500 hover:text-white">Limpar</button>
          )}
        </div>
      )}

      {open && (
        <div className="p-5 border-b border-[#1e2d45] bg-[#080b12] space-y-3">
          {/* Destino */}
          <div className="grid grid-cols-2 gap-2 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg p-1">
            <button
              type="button"
              onClick={() => setForm((p) => ({ ...p, destino: "clickup" }))}
              disabled={!hasClickup}
              className={`py-1.5 rounded-md text-xs font-semibold transition-colors disabled:opacity-30 ${
                form.destino === "clickup" ? "bg-[#7B68EE]/20 text-[#b9aefb] border border-[#7B68EE]/40" : "text-slate-500 hover:text-white"
              }`}
            >
              ClickUp (lista do projeto)
            </button>
            <button
              type="button"
              onClick={() => setForm((p) => ({ ...p, destino: "interna" }))}
              className={`py-1.5 rounded-md text-xs font-semibold transition-colors ${
                form.destino === "interna" ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30" : "text-slate-500 hover:text-white"
              }`}
            >
              Interna (GoHub)
            </button>
          </div>

          <input
            value={form.title}
            onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
            placeholder="Título da tarefa *"
            className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
          />
          <textarea
            value={form.description}
            onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
            rows={2}
            placeholder={form.destino === "interna" ? "O que será feito nesta tarefa (o cliente vê)" : "Descrição (opcional)"}
            className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500 resize-none"
          />
          {form.destino === "interna" && (
            serviceSteps.length > 0 ? (
              <select
                value={form.projectServiceId}
                onChange={(e) => setForm((p) => ({ ...p, projectServiceId: e.target.value }))}
                className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-slate-300 focus:outline-none focus:border-indigo-500"
              >
                <option value="">— serviço/etapa (agrupa pro cliente) —</option>
                {serviceSteps.map((s, i) => <option key={s.id} value={s.id}>{String(i + 1).padStart(2, "0")} · {s.name}</option>)}
              </select>
            ) : (
              <div>
                <input
                  list="etapas-list"
                  value={form.stage}
                  onChange={(e) => setForm((p) => ({ ...p, stage: e.target.value }))}
                  placeholder="Etapa (ex.: Diagnóstico) — agrupa as tarefas pro cliente"
                  className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                />
              </div>
            )
          )}
          <select
            value={form.priority}
            onChange={(e) => setForm((p) => ({ ...p, priority: e.target.value }))}
            className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-slate-300 focus:outline-none focus:border-indigo-500"
          >
            <option value="LOW">🟢 Baixa</option>
            <option value="MEDIUM">🟡 Média</option>
            <option value="HIGH">🟠 Alta</option>
            <option value="URGENT">🔴 Urgente</option>
          </select>
          <input
            list="tags-list"
            value={form.tags}
            onChange={(e) => setForm((p) => ({ ...p, tags: e.target.value }))}
            placeholder="Etiquetas, separadas por vírgula (ex.: Reels, Carrossel)"
            className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
          />
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-slate-500 text-[10px] uppercase tracking-wide block mb-1">Início</label>
              <input
                type="date"
                value={form.startDate}
                onChange={(e) => setForm((p) => ({ ...p, startDate: e.target.value }))}
                className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="text-slate-500 text-[10px] uppercase tracking-wide block mb-1">Fim / prazo</label>
              <input
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm((p) => ({ ...p, dueDate: e.target.value }))}
                className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>
          {form.destino === "interna" && (
            <select
              value={form.assigneeId}
              onChange={(e) => setForm((p) => ({ ...p, assigneeId: e.target.value }))}
              className="w-full bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-slate-300 focus:outline-none focus:border-indigo-500"
            >
              <option value="">— sem responsável —</option>
              {availableUsers.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              <option value={CLAUDE_ASSIGNEE}>{CLAUDE_LABEL}</option>
            </select>
          )}

          {error && <p className="text-red-300 text-xs">{error}</p>}

          <div className="flex justify-end gap-2">
            <button onClick={() => { setOpen(false); setError(null); }} className="px-3 py-1.5 rounded-lg text-slate-400 hover:text-white text-xs">
              Cancelar
            </button>
            <button
              onClick={create}
              disabled={saving || !form.title.trim()}
              className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-50"
            >
              {saving ? "Criando..." : "Criar tarefa"}
            </button>
          </div>
        </div>
      )}

      {internalTasks.length > 0 && (
        <div className="px-5 py-3 border-b border-[#1e2d45] flex items-center gap-2 flex-wrap">
          <div className="inline-flex bg-[#080b12] border border-[#1e2d45] rounded-lg p-0.5">
            {inboxTasks.length > 0 && (
              <button
                onClick={() => setTaskFilter("inbox")}
                className={`text-xs font-semibold px-3 py-1.5 rounded-md transition-colors flex items-center gap-1.5 ${
                  taskFilter === "inbox" ? "bg-amber-500/20 text-amber-200" : "text-amber-400/70 hover:text-amber-200"
                }`}
                title="Vieram do ClickUp e ainda não estão numa etapa"
              >
                A organizar
                <span className="bg-amber-500/25 text-amber-100 rounded-full px-1.5 tabular-nums">{inboxTasks.length}</span>
              </button>
            )}
            {(["all", "doing", "done"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setTaskFilter(f)}
                className={`text-xs font-semibold px-3 py-1.5 rounded-md transition-colors ${taskFilter === f ? "bg-[#1e2d45] text-white" : "text-slate-500 hover:text-white"}`}
              >
                {f === "all" ? "Tudo" : f === "doing" ? "Em andamento" : "Concluído"}
              </button>
            ))}
          </div>
          <input
            value={taskQuery}
            onChange={(e) => setTaskQuery(e.target.value)}
            placeholder="Buscar tarefa…"
            className="flex-1 min-w-[140px] bg-[#080b12] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
          />
          {projectTags.length > 0 && (
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              title="Filtrar por etiqueta"
              className={`bg-[#080b12] border rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:border-indigo-500 ${tagFilter ? "border-indigo-500/60 text-indigo-200" : "border-[#1e2d45] text-slate-400"}`}
            >
              <option value="">🏷 Todas as etiquetas</option>
              {projectTags.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          )}
          {/* Concluídas ficam fora da vista por padrão — elas só enchem a tela. */}
          {taskFilter === "all" && (
            <label className="flex items-center gap-1.5 text-[11px] text-slate-500 hover:text-slate-300 cursor-pointer select-none" title="Mostrar as tarefas já aprovadas">
              <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} className="w-3.5 h-3.5 rounded accent-emerald-500" />
              Concluídas ({internalTasks.filter((t) => t.done && !t.ignored).length})
            </label>
          )}
          {serviceSteps.length > 0 && (
            <button
              onClick={() => setCollapsed(collapsed.size > 0 ? new Set() : new Set(serviceSteps.map((s) => s.id)))}
              className="text-[11px] text-slate-500 hover:text-slate-300 flex items-center gap-1"
              title={collapsed.size > 0 ? "Abrir todas as etapas" : "Fechar todas as etapas"}
            >
              {collapsed.size > 0 ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
              {collapsed.size > 0 ? "Abrir todas" : "Fechar todas"}
            </button>
          )}
        </div>
      )}

      {taskFilter === "inbox" ? (
        <ProjectInbox
          embedded
          projectId={projectId}
          tasks={inboxTasks}
          ignoredTasks={ignoredTasks}
          serviceSteps={serviceSteps}
          clickupUrlBase={null}
        />
      ) : (() => {
        const rowOf = (t: InternalTask) => {
          const start = t.startDate ? new Date(t.startDate) : null;
          const due = t.dueDate ? new Date(t.dueDate) : null;
          const overdue = due && due < new Date() && !t.done;
          const prio = PRIORITY_PILL[t.priority] ?? PRIORITY_PILL.MEDIUM;
          return (
            <div key={t.id} className={`flex items-start gap-3 px-5 py-2.5 group ${selectMode && selected.has(t.id) ? "bg-indigo-500/10" : "hover:bg-[#080b12]"}`}>
              {selectMode ? (
                <input
                  type="checkbox"
                  checked={selected.has(t.id)}
                  onChange={() => toggleSelect(t.id)}
                  className="w-4 h-4 mt-0.5 rounded cursor-pointer flex-shrink-0 accent-indigo-500"
                  title="Selecionar"
                />
              ) : (
                <button
                  onClick={() => toggleDone(t)}
                  title={t.done ? "Reabrir" : "Concluir"}
                  aria-label={t.done ? "Reabrir tarefa" : "Concluir tarefa"}
                  className={`mt-0.5 w-4 h-4 rounded-full border flex-shrink-0 flex items-center justify-center transition-colors ${
                    t.done
                      ? "bg-emerald-500 border-emerald-500 text-[#0a0f1a]"
                      : "border-slate-600 hover:border-emerald-400 text-transparent hover:text-emerald-400"
                  }`}
                >
                  <Check className="w-2.5 h-2.5" strokeWidth={3.5} />
                </button>
              )}

              {inline?.id === t.id && inline.field === "title" ? (
                <div className="min-w-0 flex-1">
                  <input
                    // Entra já focado e com o texto selecionado: digitar substitui.
                    ref={(el) => { if (el && document.activeElement !== el) { el.focus(); el.select(); } }}
                    value={inline.value}
                    onChange={(e) => setInline({ ...inline, value: e.target.value })}
                    onKeyDown={inlineKeys}
                    onBlur={inlineBlur}
                    aria-label="Título da tarefa"
                    className="w-full bg-[#080b12] border border-indigo-500/60 rounded px-2 py-1 text-[13px] text-white focus:outline-none"
                  />
                  <p className="text-[10px] text-slate-600 mt-1">Enter salva · Esc cancela</p>
                </div>
              ) : (
              <button onClick={() => (selectMode ? toggleSelect(t.id) : setEditingId(t.id))} className="min-w-0 flex-1 text-left cursor-pointer">
                <div className="flex items-center gap-1.5">
                  <span className={`text-[13px] leading-snug ${t.done ? "text-slate-500 line-through" : "text-slate-100"}`}>
                    {t.title}
                  </span>
                  {!t.visibleToClient && <Lock className="w-3 h-3 text-slate-600 flex-none" strokeWidth={2.5} aria-label="Interna — não aparece pro cliente" />}
                  {t.clickupTaskId && <RefreshCw className="w-3 h-3 text-[#7B68EE] flex-none" strokeWidth={2.5} aria-label="Vinculada ao ClickUp" />}
                </div>
                <div className="text-[10px] mt-1 flex items-center gap-1.5 flex-wrap text-slate-600">
                  <span className={prio.cls}>{prio.label}</span>
                  {t.tags.map((tag) => (
                    <span key={tag} className={`border rounded-full px-1.5 leading-4 font-medium ${tagTone(tag)}`}>{tag}</span>
                  ))}
                  {!t.projectServiceId && t.stage && <><span>·</span><span className="text-indigo-300">{t.stage}</span></>}
                  {t.assigneeName && <><span>·</span><span>{t.assigneeName}</span></>}
                  {t.checklist.length > 0 && <><span>·</span><span>{t.checklist.filter((c) => c.done).length}/{t.checklist.length} ✓</span></>}
                  {t.comments.length > 0 && <><span>·</span><span>💬 {t.comments.length}</span></>}
                  {!t.done && (() => {
                    const pend = pendentesDe(t);
                    if (!pend.length) return null;
                    return (
                      <span
                        className="inline-flex items-center gap-1 border border-amber-500/40 bg-amber-500/10 text-amber-200 rounded-full px-1.5 leading-4 font-medium max-w-[260px]"
                        title={`Aguardando: ${pend.map((d) => d.title).join(" · ")}`}
                      >
                        <Clock className="w-2.5 h-2.5 flex-none" />
                        <span className="truncate">Aguardando: {pend[0].title}</span>
                        {pend.length > 1 && <span className="flex-none">+{pend.length - 1}</span>}
                      </span>
                    );
                  })()}
                </div>
              </button>
              )}

              <div className="flex items-center gap-2 flex-none pt-0.5">
                {/* Status — troca sem abrir a tarefa */}
                {(() => {
                  // Etapa com fluxo personalizado: o select lista os passos do fluxo.
                  const fl = (t.projectServiceId ? serviceSteps.find((x) => x.id === t.projectServiceId)?.flow : null) ?? DEFAULT_FLOW;
                  const eff = effectiveFlowStatus(fl, t.flowStatus, t.status);
                  if (fl && eff) return (
                    <select
                      value={eff.id}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => { e.stopPropagation(); setFlowStatus(t, e.target.value); }}
                      title={`Status da tarefa · fluxo ${fl.name}`}
                      className={`text-[10px] font-semibold rounded-full border px-1.5 py-0.5 cursor-pointer focus:outline-none appearance-none text-center max-w-36 truncate ${colorCls(eff.color).badge}`}
                    >
                      {fl.statuses.map((s) => <option key={s.id} value={s.id} className="bg-[#0f1729] text-slate-200">{s.name}</option>)}
                    </select>
                  );
                  return (
                    <select
                      value={t.status}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => { e.stopPropagation(); setStatus(t, e.target.value); }}
                      title="Status da tarefa"
                      className={`text-[10px] font-semibold rounded-full border px-1.5 py-0.5 cursor-pointer focus:outline-none appearance-none text-center ${statusOf(t.status).badge}`}
                    >
                      {TASK_STATUS.map((s) => <option key={s.id} value={s.id} className="bg-[#0f1729] text-slate-200">{s.label}</option>)}
                    </select>
                  );
                })()}
                {inline?.id === t.id && inline.field === "dueDate" ? (
                  <input
                    type="date"
                    autoFocus
                    value={inline.value}
                    onChange={(e) => setInline({ ...inline, value: e.target.value })}
                    onKeyDown={inlineKeys}
                    onBlur={inlineBlur}
                    aria-label="Prazo"
                    className="bg-[#080b12] border border-indigo-500/60 rounded px-1.5 py-0.5 text-[11px] text-white focus:outline-none [color-scheme:dark]"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setInline({ id: t.id, field: "dueDate", value: toDateInputValue(t.dueDate) })}
                    title="Mudar o prazo"
                    className={`text-[10px] tabular-nums text-right rounded px-1 -mx-1 hover:bg-[#161f30] ${
                      due ? (overdue ? "text-red-300 font-medium" : "text-slate-500 hover:text-white")
                        : start ? "text-slate-500 hover:text-white"
                        : "text-slate-600 opacity-0 group-hover:opacity-100 hover:text-white"
                    }`}
                  >
                    {due ? formatBrazilDate(due) : start ? formatBrazilDate(start) : "+ prazo"}
                  </button>
                )}
                <button
                  onClick={() => setInline({ id: t.id, field: "title", value: t.title })}
                  className="text-slate-600 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                  title="Renomear aqui"
                  aria-label="Renomear tarefa"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => remove(t)}
                  className="text-slate-600 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity"
                  title="Excluir"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        };

        if (internalTasks.length === 0) {
          return <div className="p-5 text-slate-600 text-xs">Nenhuma tarefa interna ainda.</div>;
        }
        // Filtro (Tudo/Em andamento/Concluído) + busca.
        const q = taskQuery.trim().toLowerCase();
        const filtering = taskFilter !== "all" || q.length > 0 || tagFilter !== "";
        // Etapas concluídas: saem de "Tudo/Em andamento" (só a busca ainda acha)
        // e aparecem inteiras na aba "Concluído".
        const etapasConcluidas = new Set(serviceSteps.filter((s) => s.completedAt).map((s) => s.id));
        // Chamados ligados à etapa: mesmas regras de filtro das tarefas
        // (concluído = RESOLVED/CLOSED; em "Tudo" só aparece com "mostrar concluídas").
        const chamadoFeito = (c: Chamado) => c.status === "RESOLVED" || c.status === "CLOSED";
        const chamadosDaEtapa = (etapaId: string) => {
          const daEtapa = chamados.filter((c) => c.etapaId === etapaId);
          if (daEtapa.length === 0) return null;
          const etapaFechada = etapasConcluidas.has(etapaId);
          const visiveis = daEtapa.filter((c) => {
            if (tagFilter) return false; // chamado não tem etiqueta
            if (q && !c.title.toLowerCase().includes(q)) return false;
            if (etapaFechada) return taskFilter === "done" || !!q;
            const feito = chamadoFeito(c);
            if (taskFilter === "doing" && feito) return false;
            if (taskFilter === "done" && !feito) return false;
            if (taskFilter === "all" && feito && !showDone) return false;
            return true;
          });
          const ocultosFeitos = taskFilter === "all" && !showDone && !q && !etapaFechada
            ? daEtapa.filter(chamadoFeito).length : 0;
          if (visiveis.length === 0 && ocultosFeitos === 0) return null;
          return (
            <div className="border-t border-[#1e2d45]">
              {visiveis.map((c) => {
                const feito = chamadoFeito(c);
                const due = c.dueDate ? new Date(c.dueDate) : null;
                const atrasado = !!due && !feito && due < new Date();
                return (
                  <Link
                    key={c.id}
                    href={`/chamados/${c.id}`}
                    className="flex items-center gap-2 px-5 py-2 hover:bg-[#080b12] group"
                    title="Chamado — abre a tela do chamado"
                  >
                    <span className="text-[10px] font-semibold text-sky-300 bg-sky-500/10 border border-sky-500/25 rounded px-1.5 py-0.5 flex-none">🎫 Chamado</span>
                    <span className={`text-[13px] truncate flex-1 ${feito ? "text-slate-500 line-through" : "text-slate-200 group-hover:text-white"}`}>
                      {c.title}
                    </span>
                    <span className="text-[10px] text-slate-500 flex-none">
                      {TICKET_STATUS_LABEL[c.status] ?? c.status}
                      {c.assigneeName && <> · {c.assigneeName.split(" ")[0]}</>}
                    </span>
                    {due && (
                      <span className={`text-[10px] font-medium flex-none ${atrasado ? "text-red-300" : "text-slate-500"}`}>
                        {formatBrazilDate(due).slice(0, 5)}
                      </span>
                    )}
                  </Link>
                );
              })}
              {ocultosFeitos > 0 && (
                <button
                  onClick={() => setShowDone(true)}
                  className="w-full text-left px-5 py-1.5 text-[11px] text-slate-500 hover:text-white"
                >
                  🎫 {ocultosFeitos} chamado{ocultosFeitos > 1 ? "s" : ""} concluído{ocultosFeitos > 1 ? "s" : ""} nesta etapa · mostrar
                </button>
              )}
            </div>
          );
        };
        const list = internalTasks.filter((t) => {
          if (t.ignored) return false; // ignoradas vivem só na aba "A organizar"
          // Sem etapa + vinda do ClickUp = pertence à aba "A organizar", não a esta lista.
          if (t.clickupTaskId && !t.projectServiceId) return false;
          const etapaFechada = !!t.projectServiceId && etapasConcluidas.has(t.projectServiceId);
          if (etapaFechada) {
            if (taskFilter !== "done" && !q) return false;
          } else {
            if (taskFilter === "doing" && t.done) return false;
            if (taskFilter === "done" && !t.done) return false;
            // Em "Tudo", esconde as concluídas até você pedir pra ver.
            if (taskFilter === "all" && t.done && !showDone) return false;
          }
          if (tagFilter && !t.tags.some((x) => sameTag(x, tagFilter))) return false;
          if (q && !t.title.toLowerCase().includes(q) && !t.tags.some((x) => x.toLowerCase().includes(q))) return false;
          return true;
        });
        // Rodapé de "Tudo/Em andamento": onde foram parar as etapas concluídas.
        const rodapeConcluidas = taskFilter !== "done" && !q && etapasConcluidas.size > 0 ? (
          <button
            onClick={() => setTaskFilter("done")}
            className="w-full px-5 py-2.5 border-t border-[#1e2d45] text-left text-[11px] text-slate-500 hover:text-emerald-300 hover:bg-[#080b12]"
          >
            ✓ {etapasConcluidas.size} etapa{etapasConcluidas.size > 1 ? "s" : ""} concluída{etapasConcluidas.size > 1 ? "s" : ""} — ver em Concluído →
          </button>
        ) : null;
        if (list.length === 0 && !(taskFilter === "done" && etapasConcluidas.size > 0)) {
          return (
            <div>
              <div className="p-5 text-slate-600 text-xs">Nenhuma tarefa neste filtro.</div>
              {rodapeConcluidas}
            </div>
          );
        }
        // Sem etapas cadastradas → lista plana (comportamento antigo).
        if (serviceSteps.length === 0) {
          return (
            <div>
              <div className="divide-y divide-[#1e2d45]">{list.map(rowOf)}</div>
              {!filtering && (
                <QuickAddTask projectId={projectId} projectServiceId={null} onAdded={() => router.refresh()} />
              )}
            </div>
          );
        }
        // Com serviços → agrupa as tarefas por serviço (igual o cliente vê).
        const svcIds = new Set(serviceSteps.map((s) => s.id));
        const groups = serviceSteps.map((s, i) => ({
          id: s.id,
          label: `${String(i + 1).padStart(2, "0")} · ${s.name}`,
          tasks: list.filter((t) => t.projectServiceId === s.id),
        }));
        const noSvc = list.filter((t) => !t.projectServiceId || !svcIds.has(t.projectServiceId));

        const GroupHead = ({ label, tasks, muted, stepId, index, total, done, isOpen, onToggle, completedAt }: {
          label: string; tasks: InternalTask[]; muted?: boolean; stepId?: string; index?: number;
          total?: number; done?: number; isOpen?: boolean; onToggle?: () => void; completedAt?: string | null;
        }) => {
          // Contagem real da etapa (não a filtrada) — uma etapa 100% concluída
          // precisa mostrar 10/10 mesmo com as concluídas escondidas.
          const feitas = done ?? tasks.filter((t) => t.done).length;
          const base = total ?? tasks.length;
          const pct = base > 0 ? Math.round((feitas / base) * 100) : 0;
          const tone = muted ? null : STAGE_TONES[(index ?? 0) % STAGE_TONES.length];
          return (
            <div
              className={`px-5 pt-3 pb-2.5 border-t border-b border-l-[3px] ${
                tone ? `${tone.bg} ${tone.border}` : "bg-[#0b111c] border-[#1e2d45] border-l-slate-700"
              } ${tone ? "border-t-[#1e2d45] border-b-[#1e2d45]" : ""}`}
            >
              <div className="flex items-center justify-between gap-3">
                {stepId ? (
                  <StageRename projectId={projectId} stepId={stepId} label={label} tone={tone?.text ?? "text-white"} onDone={() => router.refresh()} />
                ) : (
                  <span className={`text-[13px] font-semibold tracking-tight ${muted ? "text-slate-400" : "text-white"}`}>{label}</span>
                )}
                <div className="flex items-center gap-2 flex-none">
                  {stepId && (() => {
                    const pasta = serviceSteps.find((x) => x.id === stepId)?.driveFolderName;
                    return (
                      <button
                        onClick={() => setDriveStepId(stepId)}
                        title={pasta ? `Artes do Drive: ${pasta}` : "Trazer as artes de uma pasta do Google Drive"}
                        className={`text-[10px] rounded-full px-1.5 py-0.5 border max-w-36 truncate ${pasta ? "text-sky-300 border-sky-500/30 hover:border-sky-400/60" : "text-slate-500 border-transparent hover:text-slate-200 hover:border-[#1e2d45]"}`}
                      >
                        📁 {pasta ? pasta : "Drive"}
                      </button>
                    );
                  })()}
                  {stepId && companyFlows.length > 0 && (() => {
                    const st = serviceSteps.find((x) => x.id === stepId);
                    return (
                      <select
                        value={st?.taskFlowId ?? ""}
                        onChange={(e) => setEtapaFlow(stepId, e.target.value || null)}
                        disabled={etapaBusy === stepId}
                        title="Fluxo de status das tarefas desta etapa"
                        className="text-[10px] text-slate-500 hover:text-slate-200 bg-transparent border border-transparent hover:border-[#1e2d45] rounded-full px-1.5 py-0.5 cursor-pointer focus:outline-none max-w-40 truncate"
                      >
                        <option value="" className="bg-[#0f1729]">{st?.flow && !st.taskFlowId ? `🔀 ${st.flow.name}` : "🔀 Fluxo do serviço"}</option>
                        {companyFlows.map((f) => <option key={f.id} value={f.id} className="bg-[#0f1729]">🔀 {f.name}</option>)}
                      </select>
                    );
                  })()}
                  {stepId && (completedAt ? (
                    <>
                      <span className="text-[10px] font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2 py-0.5">
                        ✓ Etapa concluída {formatBrazilDate(completedAt).slice(0, 5)}
                      </span>
                      <button
                        onClick={() => setEtapaConcluida(stepId, false)}
                        disabled={etapaBusy === stepId}
                        className="text-[10px] text-slate-500 hover:text-white disabled:opacity-40"
                        title="Volta a etapa pra lista ativa"
                      >
                        Reabrir
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => setEtapaConcluida(stepId, true, base - feitas)}
                      disabled={etapaBusy === stepId}
                      className="text-[10px] font-medium text-slate-500 hover:text-emerald-300 border border-transparent hover:border-emerald-500/30 rounded-full px-2 py-0.5 disabled:opacity-40"
                      title="Concluir a etapa — ela sai da lista e vai pra aba Concluído"
                    >
                      ✓ Concluir etapa
                    </button>
                  ))}
                  <span className="text-[11px] text-slate-500 font-medium tabular-nums">{feitas}/{base}</span>
                  {onToggle && (
                    <button
                      onClick={onToggle}
                      className="text-slate-500 hover:text-white transition-colors"
                      title={isOpen ? "Fechar etapa" : "Abrir etapa"}
                      aria-expanded={isOpen}
                    >
                      {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  )}
                </div>
              </div>
              {base > 0 && (
                <div className="mt-1.5 h-[3px] rounded-full bg-black/40 overflow-hidden">
                  <div className={`h-full rounded-full ${pct === 100 ? "bg-emerald-500" : tone ? tone.bar : "bg-slate-600"}`} style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
          );
        };

        return (
          <div>
            {groups.filter((g) => {
              const fechada = etapasConcluidas.has(g.id);
              if (taskFilter === "done") return fechada || g.tasks.length > 0;
              if (fechada) return !!q && g.tasks.length > 0;
              return !filtering || g.tasks.length > 0;
            }).map((g, gi) => {
              const aberta = !collapsed.has(g.id);
              const toggle = () => setCollapsed((prev) => {
                const next = new Set(prev);
                if (next.has(g.id)) next.delete(g.id); else next.add(g.id);
                return next;
              });
              const step = serviceSteps.find((s) => s.id === g.id);
              const totalReal = step?.taskCount ?? g.tasks.length;
              const doneReal  = step?.doneCount ?? g.tasks.filter((t) => t.done).length;
              // Etapa sem nada na tela: distingue "não tem tarefa" de "tem, mas
              // estão escondidas" — senão parece que falta executar o que já foi feito.
              const escondidas = totalReal - g.tasks.length;
              // Tudo pronto e a etapa ainda aberta → sugere concluir.
              const sugerir = !step?.completedAt && totalReal > 0 && doneReal === totalReal && !etapaSemSugestao.has(g.id);
              return (
                <div key={g.id}>
                  <GroupHead
                    label={g.label} tasks={g.tasks} stepId={g.id} index={gi}
                    total={totalReal} done={doneReal}
                    isOpen={aberta} onToggle={toggle}
                    completedAt={step?.completedAt ?? null}
                  />
                  {sugerir && (
                    <div className="px-5 py-2.5 flex flex-wrap items-center gap-2 border-b border-[#1e2d45] bg-emerald-500/[0.06] text-[12px] text-emerald-200">
                      <span>🎉 Todas as tarefas desta etapa estão concluídas. Concluir a etapa?</span>
                      <button
                        onClick={() => setEtapaConcluida(g.id, true)}
                        disabled={etapaBusy === g.id}
                        className="text-[11px] font-semibold px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40"
                      >
                        Concluir etapa
                      </button>
                      <button
                        onClick={() => setEtapaSemSugestao((prev) => new Set(prev).add(g.id))}
                        className="text-[11px] text-emerald-300/70 hover:text-white"
                      >
                        Agora não
                      </button>
                    </div>
                  )}
                  {aberta && (
                    <>
                      {g.tasks.length === 0
                        ? (
                          <div className="px-5 py-2.5 text-[11px] italic">
                            {totalReal === 0
                              ? <span className="text-slate-600">nenhuma tarefa nesta etapa</span>
                              : doneReal === totalReal
                                ? (sugerir ? null : <span className="text-emerald-400/80">tudo concluído nesta etapa ✓</span>)
                                : <span className="text-slate-500">{escondidas} tarefa{escondidas > 1 ? "s" : ""} oculta{escondidas > 1 ? "s" : ""} pelo filtro</span>}
                          </div>
                        )
                        : <div className="divide-y divide-[#1e2d45]">{g.tasks.map(rowOf)}</div>}
                      {chamadosDaEtapa(g.id)}
                      {/* Entrada rápida — some quando há filtro/busca ativa, pra não
                          criar tarefa que sumiria da vista logo em seguida. */}
                      {!filtering && (
                        <QuickAddTask projectId={projectId} projectServiceId={g.id} onAdded={() => router.refresh()} />
                      )}
                    </>
                  )}
                </div>
              );
            })}
            {noSvc.length > 0 && (
              <div>
                <GroupHead label="Sem etapa — a organizar" tasks={noSvc} muted />
                <div className="divide-y divide-[#1e2d45]">{noSvc.map(rowOf)}</div>
              </div>
            )}
            {rodapeConcluidas}
          </div>
        );
      })()}

      {/* Modal de edição da tarefa (85% da tela) */}
      {editingId && (() => {
        const t = internalTasks.find((x) => x.id === editingId);
        if (!t) return null;

        // Irmãs da MESMA etapa, na ordem da lista — permite passar de tarefa em
        // tarefa sem fechar o modal. Ignoradas ficam de fora.
        const irmas = internalTasks.filter((x) => !x.ignored && x.projectServiceId === t.projectServiceId);
        const idx = irmas.findIndex((x) => x.id === t.id);
        const anterior = idx > 0 ? irmas[idx - 1] : null;
        const proxima  = idx >= 0 && idx < irmas.length - 1 ? irmas[idx + 1] : null;
        const etapaNome = serviceSteps.find((s) => s.id === t.projectServiceId)?.name ?? t.stage ?? "Sem etapa";

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={closeTaskModal}>
            <div className="w-[92vw] h-[88vh] max-w-7xl bg-[#0b111c] border border-[#1e2d45] rounded-2xl shadow-2xl flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
              {/* O título mora só dentro do editor (é editável lá) — aqui fica
                  a navegação entre tarefas da etapa, o carimbo e o fechar. */}
              <div className="flex items-center gap-3 px-5 py-2.5 border-b border-[#1e2d45] flex-shrink-0">
                {irmas.length > 1 && (
                  <div className="flex items-center gap-1 flex-none">
                    <button
                      onClick={() => anterior && setEditingId(anterior.id)}
                      disabled={!anterior}
                      title={anterior ? `Anterior: ${anterior.title}` : "Já é a primeira"}
                      className="p-1 rounded text-slate-500 hover:text-white hover:bg-[#161f30] disabled:opacity-25 disabled:cursor-not-allowed"
                      aria-label="Tarefa anterior"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-[11px] text-slate-500 tabular-nums select-none">{idx + 1}/{irmas.length}</span>
                    <button
                      onClick={() => proxima && setEditingId(proxima.id)}
                      disabled={!proxima}
                      title={proxima ? `Próxima: ${proxima.title}` : "Já é a última"}
                      className="p-1 rounded text-slate-500 hover:text-white hover:bg-[#161f30] disabled:opacity-25 disabled:cursor-not-allowed"
                      aria-label="Próxima tarefa"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Pular direto pra qualquer tarefa da etapa */}
                {irmas.length > 1 ? (
                  <select
                    value={t.id}
                    onChange={(e) => setEditingId(e.target.value)}
                    title={`Tarefas em ${etapaNome}`}
                    className="min-w-0 flex-1 bg-[#0a0f1a] border border-[#1e2d45] rounded px-2 py-1 text-[11px] text-slate-300 focus:outline-none focus:border-indigo-500"
                  >
                    {irmas.map((x, i) => (
                      <option key={x.id} value={x.id}>
                        {String(i + 1).padStart(2, "0")} · {x.done ? "✓ " : ""}{x.title}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="flex-1" />
                )}

                <p className="text-slate-500 text-[11px] flex-none hidden sm:block">
                  Atualizada {new Date(t.updatedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" })}
                </p>
                <button onClick={closeTaskModal} className="text-slate-500 hover:text-white flex-shrink-0" aria-label="Fechar"><X className="w-5 h-5" /></button>
              </div>
              {/* Caminho da tarefa: cliente › etapa › tarefa — pra saber onde ela está. */}
              <nav aria-label="Caminho da tarefa" className="flex items-center gap-1.5 px-6 pt-3 text-xs min-w-0 flex-shrink-0">
                {clientName && <><span className="text-slate-400 font-medium truncate max-w-[30%]" title={clientName}>{clientName}</span><ChevronRight className="w-3.5 h-3.5 text-slate-600 flex-none" /></>}
                <span className="text-indigo-300 font-medium truncate max-w-[30%]" title={etapaNome}>{etapaNome}</span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-600 flex-none" />
                <span className="text-white font-semibold truncate min-w-0" title={t.title}>{t.title}</span>
                <CodeChip code={taskCode(t.id)} title={t.title} />
              </nav>
              <div className="flex-1 min-h-0 px-6 py-5">
                {/* key = id: troca de tarefa REMONTA o editor. Sem isso os campos
                    (inicializados por useState) manteriam os valores da anterior. */}
                <TaskEditor key={t.id} projectId={projectId} task={t} onClose={() => setEditingId(null)} stageSuggestions={knownStages} tagSuggestions={tagSuggestions} depOptions={depOptions} serviceSteps={serviceSteps} hasClickup={hasClickup} availableUsers={availableUsers} clientId={clientId} hasApprovalGroup={hasApprovalGroup} />
              </div>
            </div>
          </div>
        );
      })()}
      {driveStepId && (
        <DriveArtes
          projectId={projectId}
          stepId={driveStepId}
          stepName={serviceSteps.find((s) => s.id === driveStepId)?.name ?? ""}
          onClose={() => { setDriveStepId(null); router.refresh(); }}
          onDone={() => router.refresh()}
        />
      )}
    </div>
  );
}

/**
 * ID curto da tarefa — vai no nome do arquivo no Drive ("K7Q2X - Título - 1.png")
 * quando o nome da arte não bate com o da tarefa. Clicar copia o nome sugerido.
 */
function CodeChip({ code, title }: { code: string; title: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(`${code} - ${title}`).then(() => { setOk(true); setTimeout(() => setOk(false), 1500); }).catch(() => {});
      }}
      title={`ID da tarefa. Põe no nome do arquivo no Drive pra ligar a arte a esta tarefa.\nClique pra copiar: ${code} - ${title}`}
      className="flex-none text-[10px] font-mono text-slate-500 hover:text-sky-300 border border-[#1e2d45] hover:border-sky-500/40 rounded px-1.5 py-0.5"
    >
      {ok ? "copiado ✓" : `ID ${code}`}
    </button>
  );
}

/**
 * Etiquetas da tarefa: chips + campo. Enter ou vírgula adiciona, escolher na
 * lista de sugestões adiciona direto, Backspace no campo vazio tira a última.
 */
function TagEditor({ value, onChange, suggestions }: { value: string[]; onChange: (next: string[]) => void; suggestions: string[] }) {
  const [draft, setDraft] = useState("");
  function add(raw: string) {
    setDraft("");
    const next = normalizeTags([...value, ...raw.split(",")]);
    if (next.length !== value.length) onChange(next);
  }
  const livres = suggestions.filter((s) => !value.some((v) => sameTag(v, s)));
  return (
    <div className="flex flex-wrap items-center gap-1.5 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-2 py-1.5 focus-within:border-indigo-500">
      {value.map((t) => (
        <span key={t} className={`inline-flex items-center gap-1 text-[11px] font-medium border rounded-full pl-2 pr-1 py-0.5 ${tagTone(t)}`}>
          {t}
          <button type="button" onClick={() => onChange(value.filter((x) => x !== t))} className="opacity-60 hover:opacity-100" aria-label={`Tirar etiqueta ${t}`}>
            <X className="w-3 h-3" />
          </button>
        </span>
      ))}
      <input
        list="tags-editor-list"
        value={draft}
        onChange={(e) => {
          const v = e.target.value;
          const it = (e.nativeEvent as InputEvent).inputType;
          // Escolheu na lista de sugestões (o navegador troca o valor inteiro).
          if ((!it || it === "insertReplacementText") && livres.some((s) => s === v)) return add(v);
          if (v.includes(",")) return add(v);
          setDraft(v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); if (draft.trim()) add(draft); }
          if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => { if (draft.trim()) add(draft); }}
        placeholder={value.length ? "+ etiqueta" : "Ex.: Reels, Carrossel, Stories"}
        maxLength={TAG_MAX}
        className="flex-1 min-w-[110px] bg-transparent text-xs text-white placeholder-slate-600 focus:outline-none py-0.5"
      />
      <datalist id="tags-editor-list">{livres.map((s) => <option key={s} value={s} />)}</datalist>
    </div>
  );
}

/**
 * Nome da etapa editável direto no cabeçalho do grupo. Clica, edita, e salva
 * sozinho ao sair do campo (blur) ou no Enter — sem botão de gravar. Esc
 * descarta. Antes só dava pra renomear pelo ⚙ Configurar projeto.
 */
function StageRename({
  projectId, stepId, label, tone, onDone,
}: {
  projectId: string;
  stepId: string;
  label: string;   // "01 · Nome da etapa"
  tone: string;
  onDone: () => void;
}) {
  // O rótulo vem prefixado com a ordem ("01 · X"); só o nome é editável.
  const sep = label.indexOf("·");
  const prefix = sep >= 0 ? label.slice(0, sep + 1) : "";
  const nameOnly = sep >= 0 ? label.slice(sep + 1).trim() : label;

  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(nameOnly);
  const [saving, setSaving] = useState(false);

  async function save() {
    const v = value.trim();
    setEditing(false);
    if (!v || v === nameOnly) { setValue(nameOnly); return; }
    setSaving(true);
    const res = await fetch(`/api/projetos/${projectId}/servicos/${stepId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ name: v }),
    }).catch(() => null);
    setSaving(false);
    if (res?.ok) onDone();
    else setValue(nameOnly); // falhou: volta o nome antigo
  }

  if (!editing) {
    return (
      <button
        onClick={() => { setValue(nameOnly); setEditing(true); }}
        title="Clique pra renomear a etapa"
        className="min-w-0 flex items-center gap-1.5 text-left group/stage"
      >
        <span className={`text-[13px] font-semibold tracking-tight truncate ${tone}`}>
          {prefix} {saving ? "salvando…" : nameOnly}
        </span>
        <Pencil className="w-3 h-3 text-slate-600 opacity-0 group-hover/stage:opacity-100 transition-opacity flex-none" />
      </button>
    );
  }

  return (
    <div className="min-w-0 flex items-center gap-1.5 flex-1">
      <span className={`text-[13px] font-semibold tracking-tight flex-none ${tone}`}>{prefix}</span>
      <input
        autoFocus
        value={value}
        // Seleciona tudo ao abrir — clica e já digita por cima, sem apagar na mão.
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
          if (e.key === "Escape") { e.preventDefault(); setValue(nameOnly); setEditing(false); }
        }}
        className={`flex-1 min-w-0 bg-black/30 border border-white/15 rounded px-1.5 py-0.5 text-[13px] font-semibold tracking-tight ${tone} focus:outline-none focus:border-white/40`}
      />
    </div>
  );
}

/**
 * Entrada rápida de tarefa, no estilo ClickUp: uma linha discreta no fim de cada
 * etapa. Digita + Enter salva e o campo continua aberto pra próxima — é o que
 * torna prático cadastrar 5 tarefas seguidas sem abrir formulário.
 * Cria sempre como tarefa INTERNA (instantâneo). Pro ClickUp / campos completos
 * (prazo, responsável, prioridade) existe o botão "+ Nova tarefa".
 */
function QuickAddTask({
  projectId, projectServiceId, onAdded,
}: {
  projectId: string;
  projectServiceId: string | null;
  onAdded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  // Tarefas já gravadas nesta sessão de digitação. Ficam como linhas otimistas
  // até fechar — atualizar a página a cada Enter remontava o campo e engolia a
  // digitação seguinte.
  const [justAdded, setJustAdded] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  function close() {
    setTitle("");
    setOpen(false);
    if (justAdded.length > 0) { setJustAdded([]); onAdded(); }
  }

  async function submit() {
    const v = title.trim();
    if (!v) { close(); return; }
    setSaving(true);
    setTitle("");
    const res = await fetch(`/api/projetos/${projectId}/tasks`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ destino: "interna", title: v, projectServiceId }),
    }).catch(() => null);
    setSaving(false);
    if (res?.ok) setJustAdded((prev) => [...prev, v]);
    else setTitle(v); // falhou: devolve o texto pra não perder o que foi digitado
    inputRef.current?.focus();
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="w-full flex items-center gap-1.5 px-5 py-2 text-[11px] text-slate-600 hover:text-indigo-300 hover:bg-[#080b12] transition-colors text-left"
      >
        <Plus className="w-3 h-3" strokeWidth={2.5} /> Adicionar tarefa
      </button>
    );
  }

  return (
    <div>
      {justAdded.map((t, i) => (
        <div key={i} className="flex items-center gap-3 px-5 py-2.5 border-t border-[#1e2d45]">
          <span className="w-4 h-4 rounded-full border border-slate-600 flex-none" />
          <span className="text-[13px] text-slate-100 flex-1">{t}</span>
          <Check className="w-3.5 h-3.5 text-emerald-400 flex-none" strokeWidth={3} />
        </div>
      ))}
      <div className="flex items-center gap-3 px-5 py-2.5 bg-[#080b12] border-t border-[#1e2d45]">
        <span className="w-4 h-4 rounded-full border border-slate-700 flex-none" />
        <input
          ref={inputRef}
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); submit(); }
            if (e.key === "Escape") { e.preventDefault(); close(); }
          }}
          onBlur={() => { if (!title.trim() && !saving) close(); }}
          placeholder="Nome da tarefa — Enter salva e continua, Esc fecha"
          className="flex-1 bg-transparent border-0 text-[13px] text-slate-100 placeholder-slate-600 focus:outline-none"
        />
        {saving && <span className="text-[10px] text-slate-500 flex-none">salvando…</span>}
      </div>
    </div>
  );
}

/** Editor inline do List ID do ClickUp. Suporta adicionar, trocar e remover. */
function ClickupListIdEditor({ projectId, current }: { projectId: string; current: string | null }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(current ?? "");
  const [saving, setSaving] = useState(false);

  async function persist(newValue: string) {
    const trimmed = newValue.trim();
    if (trimmed === (current ?? "")) {
      setEditing(false);
      return;
    }
    setSaving(true);
    const res = await fetch(`/api/projetos/${projectId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ clickupListId: trimmed }),
    });
    setSaving(false);
    if (res.ok) {
      setEditing(false);
      router.refresh();
    }
  }

  async function remove() {
    if (!confirm("Remover o vínculo ClickUp? O snapshot de tarefas é descartado — o projeto passa a ser só interno.")) return;
    await persist("");
  }

  return (
    <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5">
      <div className="flex items-center justify-between mb-2">
        <span className="text-slate-500 text-xs uppercase tracking-wider">ClickUp</span>
        {!editing && (
          <button onClick={() => setEditing(true)} className="text-slate-500 hover:text-white text-[10px]">
            {current ? "Editar" : "Vincular"}
          </button>
        )}
      </div>
      {editing ? (
        <div className="space-y-2">
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="901234567890"
            className="w-full bg-[#080b12] border border-[#1e2d45] rounded px-2 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
          />
          <p className="text-slate-600 text-[10px]">
            {current
              ? "Ao trocar, o histórico de tarefas é resetado pra refletir a nova lista."
              : "Cole o List ID pra sincronizar as tarefas do ClickUp neste projeto."}
          </p>
          <div className="flex gap-1">
            <button
              onClick={() => persist(value)}
              disabled={saving}
              className="flex-1 px-2 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-50"
            >
              {saving ? "Salvando..." : "Salvar"}
            </button>
            <button
              onClick={() => { setEditing(false); setValue(current ?? ""); }}
              className="px-2 py-1.5 text-slate-500 hover:text-white text-xs"
            >
              Cancelar
            </button>
          </div>
          {current && (
            <button
              onClick={remove}
              disabled={saving}
              className="w-full px-2 py-1.5 rounded bg-red-500/10 hover:bg-red-500/20 text-red-300 text-[11px] font-medium disabled:opacity-50"
            >
              Remover vínculo (virar só interno)
            </button>
          )}
        </div>
      ) : current ? (
        <code className="text-slate-400 text-xs font-mono break-all">{current}</code>
      ) : (
        <p className="text-slate-500 text-xs italic">Sem ClickUp — projeto só interno.</p>
      )}
    </div>
  );
}

/**
 * Segmento do projeto (Site, Mídia…). Organiza a lista/kanban por segmento.
 * Além dos quatro padrões, a equipe cria segmento novo digitando o nome — ele
 * passa a aparecer como opção nos outros projetos da empresa assim que é usado.
 */
function SegmentoSelector({
  projectId, current, used,
}: {
  projectId: string;
  current: string | null;
  used: string[];
}) {
  const router = useRouter();
  const [novo, setNovo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const padroes = DEFAULT_SEGMENTS.map((x) => x.value as string);
  const criados = Array.from(new Set([...used, ...(current ? [current] : [])]))
    .filter((t) => !padroes.includes(t))
    .sort((a, b) => a.localeCompare(b, "pt-BR"));

  async function salvar(type: string | null) {
    if ((type ?? null) === (current ?? null)) { setNovo(null); return; }
    setSaving(true);
    setErro(null);
    const res = await fetch(`/api/projetos/${projectId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ type }),
    });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setErro(body?.error ?? "Não foi possível salvar o segmento.");
      return;
    }
    setNovo(null);
    router.refresh();
  }

  return (
    <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5">
      <span className="block text-slate-500 text-xs uppercase tracking-wider mb-2">Segmento</span>
      {novo === null ? (
        <select
          value={current ?? ""}
          onChange={(e) => (e.target.value === "__novo" ? setNovo("") : salvar(e.target.value || null))}
          disabled={saving}
          className="w-full bg-[#080b12] border border-[#1e2d45] rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
        >
          <option value="">Sem segmento</option>
          {DEFAULT_SEGMENTS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
          {criados.length > 0 && (
            <optgroup label="Criados pela equipe">
              {criados.map((t) => <option key={t} value={t}>{t}</option>)}
            </optgroup>
          )}
          <option value="__novo">+ Novo segmento…</option>
        </select>
      ) : (
        <form
          onSubmit={(e) => { e.preventDefault(); if (novo.trim()) salvar(novo); }}
          className="flex gap-2"
        >
          <input
            autoFocus
            value={novo}
            onChange={(e) => setNovo(e.target.value)}
            maxLength={SEGMENT_MAX}
            placeholder="Ex.: Branding, Consultoria"
            className="flex-1 min-w-0 bg-[#080b12] border border-[#1e2d45] rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
          />
          <button type="submit" disabled={saving || !novo.trim()} className="px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-xs disabled:opacity-50">
            Criar
          </button>
          <button type="button" onClick={() => setNovo(null)} className="px-2 py-1.5 text-slate-500 hover:text-white text-xs">
            Cancelar
          </button>
        </form>
      )}
      {erro && <p className="text-red-400 text-[11px] mt-2">{erro}</p>}
      {saving && <p className="text-slate-500 text-[11px] mt-2">Salvando...</p>}
    </div>
  );
}

/**
 * Troca o setor principal do projeto.
 *
 * O setor é a casa do projeto: define quem pode ser membro (usuários do setor)
 * e, em projeto Restrito, quem consegue abrir. Projeto nascido da esteira de
 * vendas herda o setor de quem fechou a venda, então quase sempre precisa ser
 * remanejado na mão. Por isso a troca pede confirmação: os efeitos colaterais
 * (equipe limpa, visibilidade muda de dono) não são óbvios olhando o seletor.
 */
function SetorSelector({
  projectId, current, setores, restricted, memberCount,
}: {
  projectId: string;
  current: { id: string; name: string };
  setores: { id: string; name: string }[];
  restricted: boolean;
  memberCount: number;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function mover(setorId: string) {
    if (!setorId || setorId === current.id) { setEditing(false); return; }
    const destino = setores.find((x) => x.id === setorId);
    const avisos = [
      `Mover "${current.name}" → "${destino?.name ?? "outro setor"}"?`,
      "",
      memberCount > 0
        ? `• A equipe (${memberCount}) vem do setor atual: quem não estiver no setor novo sai do projeto.`
        : "• A equipe passa a ser escolhida entre os usuários do setor novo.",
    ];
    if (restricted) avisos.push("• O projeto é Restrito: quem enxerga passa a ser o setor novo.");
    if (!confirm(avisos.join("\n"))) return;

    setSaving(true);
    setErro(null);
    const res = await fetch(`/api/projetos/${projectId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ setorId }),
    });
    setSaving(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setErro(body?.error ?? "Não foi possível mover o projeto.");
      return;
    }
    setEditing(false);
    router.refresh();
  }

  return (
    <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5">
      <div className="flex items-center justify-between mb-2">
        <span className="text-slate-500 text-xs uppercase tracking-wider">Setor principal</span>
        {!editing && setores.length > 1 && (
          <button onClick={() => { setEditing(true); setErro(null); }} className="text-slate-500 hover:text-white text-[10px]">
            Mover
          </button>
        )}
      </div>

      {!editing ? (
        <div className="text-sm text-white">🏷 {current.name}</div>
      ) : (
        <div className="space-y-2">
          <select
            defaultValue={current.id}
            onChange={(e) => mover(e.target.value)}
            disabled={saving}
            className="w-full bg-[#080b12] border border-[#1e2d45] rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
          >
            {setores.map((x) => (
              <option key={x.id} value={x.id}>{x.name}{x.id === current.id ? " (atual)" : ""}</option>
            ))}
          </select>
          <button onClick={() => setEditing(false)} className="w-full px-2 py-1.5 text-slate-500 hover:text-white text-xs">
            Fechar
          </button>
        </div>
      )}

      {erro && <p className="text-red-400 text-[11px] mt-2">{erro}</p>}
      {saving && <p className="text-slate-500 text-[11px] mt-2">Movendo...</p>}
    </div>
  );
}

/** Seletor de cliente vinculado — permite editar OU criar novo cliente inline. */
function ClientSelector({
  projectId, current, companies,
}: {
  projectId: string;
  current: { id: string; name: string } | null;
  companies: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [saving, setSaving] = useState(false);

  async function setClient(companyId: string | null) {
    setSaving(true);
    await fetch(`/api/projetos/${projectId}`, {
      method:  "PATCH",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ clientCompanyId: companyId }),
    });
    setSaving(false);
    setEditing(false);
    router.refresh();
  }

  async function createAndLink() {
    if (!newName.trim()) return;
    setSaving(true);
    const res = await fetch("/api/companies", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ name: newName.trim() }),
    });
    if (res.ok) {
      const company = await res.json();
      await setClient(company.id);
      setNewName("");
      setCreating(false);
    } else {
      setSaving(false);
    }
  }

  return (
    <div className="bg-[#0a0f1a] border border-[#1e2d45] rounded-xl p-5">
      <div className="flex items-center justify-between mb-2">
        <span className="text-slate-500 text-xs uppercase tracking-wider">Cliente</span>
        {!editing && !creating && (
          <button onClick={() => setEditing(true)} className="text-slate-500 hover:text-white text-[10px]">
            Editar
          </button>
        )}
      </div>

      {!editing && !creating && (
        <div className="text-sm text-white">
          {current ? <>🏢 {current.name}</> : <span className="text-slate-600">— sem cliente</span>}
        </div>
      )}

      {editing && (
        <div className="space-y-2">
          <select
            value={current?.id ?? ""}
            onChange={(e) => setClient(e.target.value || null)}
            disabled={saving}
            className="w-full bg-[#080b12] border border-[#1e2d45] rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
          >
            <option value="">— sem cliente —</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <div className="flex gap-1">
            <button
              onClick={() => { setEditing(false); setCreating(true); }}
              className="flex-1 px-2 py-1.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-medium"
            >
              + Criar novo
            </button>
            <button
              onClick={() => setEditing(false)}
              className="px-2 py-1.5 text-slate-500 hover:text-white text-xs"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {creating && (
        <div className="space-y-2">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Nome do cliente"
            autoFocus
            className="w-full bg-[#080b12] border border-[#1e2d45] rounded px-2 py-1.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-emerald-500"
          />
          <div className="flex gap-1">
            <button
              onClick={createAndLink}
              disabled={saving || !newName.trim()}
              className="flex-1 px-2 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50"
            >
              {saving ? "Criando..." : "Criar e vincular"}
            </button>
            <button
              onClick={() => { setCreating(false); setNewName(""); }}
              className="px-2 py-1.5 text-slate-500 hover:text-white text-xs"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
