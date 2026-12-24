"use client";

import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { LinkedText } from "@/components/LinkedText";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Check, CheckCheck, Clock, AlertCircle,
  MessageCircle, MessageSquare, Hourglass, Calendar,
  Sparkles, Users, Star, Inbox, CheckCircle2, ChevronUp,
  Send, StickyNote, Target, DollarSign, Search, Bot, BotOff, Pause, Building2, Link2,
  ArrowRightLeft, ArrowRight, Ticket, User, Trophy, Ban, XCircle, Zap, Eye, EyeOff, RefreshCw, Trash2,
  Copy, ExternalLink, MoreVertical, Download, Paperclip, FileText,
  type LucideIcon,
} from "lucide-react";
import { phoneSearchVariants } from "@/lib/phone-search";
import QuickReplies from "./QuickReplies";
import AudioRecorder from "./AudioRecorder";
import { ScheduleMessageModal, ScheduledList } from "./ScheduledMessages";

type ConvStatus = "OPEN" | "PENDING" | "IN_PROGRESS" | "WAITING_CUSTOMER" | "SCHEDULED" | "CLOSED";

// Tipos de nota renderizados na timeline da conversa. Cada tipo tem
// cor/ícone próprios. Backend grava o emoji no início do body como marker.
type NoteType =
  | "STANDARD"        // amarelo  — anotação manual
  | "SCHEDULED"       // roxo     — 📅 agendamento de retorno
  | "TICKET_OPENED"   // laranja  — 🎫 chamado aberto
  | "TICKET_CLOSED"   // verde    — ✅ chamado resolvido/fechado
  | "OPP_CREATED"     // âmbar    — 💰 oportunidade criada
  | "OPP_WON"         // verde    — 🏆 oportunidade ganha
  | "OPP_LOST"        // vermelho — ❌ oportunidade perdida
  | "LEAD_CREATED"    // azul     — 🎯 lead criado
  | "LEAD_MOVED";     // ciano    — ➡️ lead mudou de etapa

/**
 * Termômetro circular SVG ao redor do avatar.
 * progress: 0 (vazio) → 1 (cheio) → 1+ (cheio + pulsando para urgência).
 * O traço se pinta progressivamente, começando do topo (rotacionado -90deg).
 */
function UrgencyMeter({ progress, color, pulse, children }: {
  progress: number; color: string; pulse: boolean; children: React.ReactNode;
}) {
  const SIZE = 32;
  const STROKE = 3;
  const radius = (SIZE - STROKE) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(progress, 1));
  const offset = circumference * (1 - clamped);
  return (
    <div className={`relative w-8 h-8 ${pulse ? "animate-pulse" : ""}`}>
      <svg className="absolute inset-0 -rotate-90" width={SIZE} height={SIZE}>
        {/* Trilho de fundo (fininho) */}
        <circle cx={SIZE/2} cy={SIZE/2} r={radius}
          stroke="rgba(148,163,184,0.15)" strokeWidth={STROKE} fill="none" />
        {/* Preenchimento (vai enchendo conforme o tempo) */}
        <circle cx={SIZE/2} cy={SIZE/2} r={radius}
          stroke={color} strokeWidth={STROKE} fill="none"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset 1s ease, stroke 800ms ease" }} />
      </svg>
      {/* Conteúdo central (iniciais do telefone) */}
      <div className="absolute inset-0 flex items-center justify-center text-[11px] font-bold text-slate-300">
        {children}
      </div>
    </div>
  );
}

/**
 * Foto do contato / do grupo (vem do CDN do WhatsApp via Evolution).
 * Sem foto — ou com a URL já expirada (onError) — cai nas iniciais, que é o
 * que a caixa sempre mostrou. Foto é enfeite: nunca some com o avatar nem
 * quebra o termômetro de urgência em volta.
 */
function ConvPhoto({ phone, hasPhoto, size, fallback, bust }: {
  phone: string; hasPhoto: boolean; size: number; fallback: React.ReactNode; bust?: number;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [bust, phone]);
  if (!hasPhoto || broken) return <>{fallback}</>;
  return (
    // A imagem vem do NOSSO domínio (proxy), não do CDN da Meta: bloqueador de
    // rastreador (Opera GX, Brave, uBlock) corta pps.whatsapp.net e a foto
    // nunca chegava na tela.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/api/whatsapp/avatar?phone=${encodeURIComponent(phone)}${bust ? `&v=${bust}` : ""}`}
      alt=""
      loading="lazy"
      className="rounded-full object-cover"
      style={{ width: size, height: size }}
      onError={() => setBroken(true)}
    />
  );
}

// LinkedText (links com copiar/abrir) mora em @/components/LinkedText.

const CONV_STATUS_META: Record<ConvStatus, { label: string; dot: string; chip: string }> = {
  OPEN:             { label: "Aberta",            dot: "bg-cyan-400",                      chip: "bg-cyan-500/15 text-cyan-300 border-cyan-500/25" },
  PENDING:          { label: "Sem atendimento",   dot: "bg-red-400 animate-pulse",         chip: "bg-red-500/15 text-red-300 border-red-500/25" },
  IN_PROGRESS:      { label: "Em atendimento",    dot: "bg-yellow-400",                    chip: "bg-yellow-500/15 text-yellow-300 border-yellow-500/25" },
  WAITING_CUSTOMER: { label: "Aguardando cliente", dot: "bg-blue-400",                     chip: "bg-blue-500/15 text-blue-300 border-blue-500/25" },
  SCHEDULED:        { label: "Aguardando retorno", dot: "bg-purple-400",                   chip: "bg-purple-500/15 text-purple-300 border-purple-500/25" },
  CLOSED:           { label: "Finalizada",        dot: "bg-slate-500",                     chip: "bg-slate-500/15 text-slate-400 border-slate-500/25" },
};


/**
 * Formata um número de telefone para exibição amigável.
 * - @g.us → "(grupo)"
 * - @lid  → "(id interno)" — identificador anônimo do WhatsApp Business
 * - Brasil (+55): +55 (XX) XXXXX-XXXX
 * - Outros: exibe com + e separadores
 */
// Ícone do documento por MIME/extensão — mesmo vocabulário dos anexos de
// chamado (src/components/attachments/upload.ts), pra não ter dois padrões.
function docIcon(mime: string, name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (mime === "application/pdf" || ext === "pdf") return "📕";
  if (["xls", "xlsx", "csv", "ods"].includes(ext)) return "📊";
  if (["doc", "docx", "odt", "rtf", "txt"].includes(ext)) return "📄";
  if (["ppt", "pptx", "key", "odp"].includes(ext)) return "📽️";
  if (["zip", "rar", "7z", "gz", "tar"].includes(ext)) return "🗜️";
  return "📎";
}

// Teto do documento enviado pelo painel. O base64 passa pelo Next (não é o
// upload direto pro MinIO dos chamados), então é proposital ser conservador.
const DOC_MAX_BYTES = 10 * 1024 * 1024;

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^;]+;base64,/, ""));
    r.onerror = () => reject(new Error("Falha ao ler o arquivo."));
    r.readAsDataURL(file);
  });
}

function formatFileSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function formatPhone(phone: string): string {
  if (phone.includes("@g.us")) return "(grupo)";
  if (phone.includes("@lid")) return "(id interno)";
  if (phone.includes("@")) return phone.split("@")[0];

  const digits = phone.replace(/\D/g, "");

  // Brasil: 55 + DDD (2) + número (8 ou 9)
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    const ddd  = digits.slice(2, 4);
    const num  = digits.slice(4);
    const part = num.length === 9
      ? `${num.slice(0, 5)}-${num.slice(5)}`
      : `${num.slice(0, 4)}-${num.slice(4)}`;
    return `+55 (${ddd}) ${part}`;
  }

  // Genérico: +XXXXXXXXXXXXX
  return `+${digits}`;
}

interface Instance {
  id: string;
  instanceName: string;
  label?: string | null;
  phone: string | null;
  status: "CONNECTED" | "DISCONNECTED" | "CONNECTING";
  company: { id: string; name: string } | null;
}

interface CompanyContactInfo {
  id: string;
  name: string | null;
  role: string;
  hasAccess: boolean;
  /** null = cliente indefinido (só o nome do contato/grupo está guardado). */
  company: { id: string; name: string } | null;
}

interface Conversation {
  phone: string;
  companyId: string;
  lead: {
    id: string; name: string | null; status: string; notes: string | null;
    pipeline: string | null; pipelineStage: string | null;
    attendanceStatus: string | null; expectedReturnAt: string | null;
    value?: number | null;
    companyId?: string;
  } | null;
  lastMsg: {
    body: string;
    direction: string;
    receivedAt: string;
    participantPhone: string | null;
    instance: { instanceName: string } | null;
  } | null;
  companyContact: CompanyContactInfo | null;
  // true quando a última mensagem NOSSA foi do agente de IA (ninguém humano
  // respondeu depois). Alimenta o filtro "IA" — precisa assumir/finalizar.
  lastOutboundByAI?: boolean;
  // Dados da Conversation (Sprint 3) — populado por page.tsx via convByKey
  conversation: {
    id: string;
    status: ConvStatus;
    statusUpdatedAt: string;
    unreadCount: number;
    assigneeId: string | null;
    assignee: { id: string; name: string } | null;
    setorId: string | null;
    setor: { id: string; name: string } | null;
    excludeFromGamification?: boolean;
    // Agente de IA autônomo — estado do bot nesta conversa
    aiMode?: "ACTIVE" | "PAUSED_HUMAN" | "OFF";
    // Resultado da última tentativa do agente nesta conversa (diagnóstico)
    aiLastResult?: string | null;
    aiLastRunAt?: string | null;
    // Follow-up em etapas: etapa atual (0 = fora) e "sem retorno"
    followUpStage?: number;
    followUpLastAt?: string | null;
    followUpExhaustedAt?: string | null;
    // Pedido manual de follow-up (o atendente marcou "cobra por mim")
    followUpRequestedAt?: string | null;
  } | null;
}

// Selo do follow-up: em que etapa a conversa está ou se esgotou sem resposta.
function followUpChip(c: { followUpStage?: number; followUpLastAt?: string | null; followUpExhaustedAt?: string | null; followUpRequestedAt?: string | null } | null | undefined) {
  if (!c) return null;
  const when = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  if (c.followUpExhaustedAt) {
    return {
      label: "Sem retorno",
      cls: "text-slate-300 bg-slate-500/15 border-slate-500/30",
      title: `Follow-up esgotado em ${when(c.followUpExhaustedAt)} — nenhuma etapa teve resposta`,
    };
  }
  if (c.followUpRequestedAt && !(c.followUpStage ?? 0)) {
    return {
      label: "🔁 Follow-up pedido",
      cls: "text-sky-300 bg-sky-500/10 border-sky-500/30",
      title: `Follow-up pedido em ${when(c.followUpRequestedAt)} — o agente cobra quando vencer a etapa 1; se o contato responder, para sozinho`,
    };
  }
  if ((c.followUpStage ?? 0) > 0) {
    return {
      label: `🔁 Follow-up ${c.followUpStage}`,
      cls: "text-amber-300 bg-amber-500/10 border-amber-500/30",
      title: `Etapa ${c.followUpStage} do follow-up enviada${c.followUpLastAt ? ` em ${when(c.followUpLastAt)}` : ""} — se o contato responder, cai pro time`,
    };
  }
  return null;
}

// Tradução do código gravado pelo motor (Conversation.aiLastResult) pra quem
// atende. "warn" = o agente QUERIA responder e algo impediu — vale destacar.
function describeAiResult(code: string | null | undefined): { text: string; warn: boolean } | null {
  if (!code) return null;
  if (code.startsWith("ok:")) {
    if (code === "ok:NONE:sem_envio") return { text: "leu a conversa e não viu nada pendente", warn: false };
    if (code.endsWith(":sem_envio")) return { text: "passou pro time sem mandar mensagem ao contato", warn: true };
    if (code === "ok:NONE") return { text: "respondeu", warn: false };
    if (code === "ok:AGENDAR") return { text: "agendou a reunião", warn: false };
    return { text: "respondeu e passou pro time", warn: false };
  }
  const map: Record<string, { text: string; warn: boolean }> = {
    aiMode_PAUSED_HUMAN: { text: "pausada — um humano assumiu (clique no robô pra ela reassumir)", warn: false },
    aiMode_OFF: { text: "desligada nesta conversa", warn: false },
    aguardando_gatilho: { text: "esperando a palavra-gatilho da campanha", warn: false },
    closed: { text: "conversa finalizada", warn: false },
    last_not_inbound: { text: "nada pendente do contato", warn: false },
    human_replied_during_ai: { text: "um atendente respondeu enquanto ela pensava", warn: false },
    paused_during_ai: { text: "foi pausada enquanto pensava", warn: false },
    followup_respondeu_time: { text: "o contato respondeu ao follow-up — passou pro time", warn: false },
    retomada_nada_pendente: { text: "reativada — a última fala já foi respondida, ela espera a próxima mensagem do contato", warn: false },
    agendar_sem_pedido_do_contato: { text: "tentou agendar sem o contato ter pedido — bloqueado", warn: true },
    contato_escreveu_durante_ia: { text: "o contato mandou outra mensagem enquanto ela pensava — respondeu tudo junto na rodada seguinte", warn: false },
    ai_QUOTA: { text: "cota de IA da empresa esgotada", warn: true },
    ai_NO_CONFIG: { text: "IA sem configuração (chave/modelo)", warn: true },
    ai_AI_ERROR: { text: "o provedor de IA não respondeu", warn: true },
    bad_json: { text: "a IA respondeu fora do formato", warn: true },
    send_failed: { text: "a mensagem não saiu pelo WhatsApp (instância?)", warn: true },
    erro_interno: { text: "erro interno no agente", warn: true },
  };
  return map[code] ?? { text: code, warn: false };
}

interface WaMessage {
  id: string;
  externalId?: string | null;
  body: string;
  direction: string;
  receivedAt: string;
  participantPhone: string | null;
  participantName: string | null;
  instance: { instanceName: string } | null;
  campaign: { id: string; name: string } | null;
  // User do LeadHub que enviou a mensagem (visível só na UI interna).
  // Mensagens antigas e mensagens vindas do webhook ficam null.
  sentBy?: { id: string; name: string } | null;
  // Mensagem gerada pelo agente de IA (auto-agent) — balão diferenciado.
  sentByAI?: boolean;
  // Apagada no WhatsApp pelo remetente (conteúdo mantido; UI mostra aviso).
  deletedAt?: string | null;
  // Reações emoji: reatorKey → { emoji, name, fromMe }
  reactions?: Record<string, { emoji: string; name?: string | null; fromMe?: boolean }> | null;
  // Recibos por participante (grupo): jid → { ack }. Vazio/ausente = Evolution
  // não envia recibo individual — a UI fica em silêncio.
  receiptsByUser?: Record<string, { ack: number; at?: string }> | null;
  ack?: number | null;
  quotedId?: string | null;
  quotedBody?: string | null;
  // mediaBase64 NÃO é mais retornado pela API de listagem (peso de ~400KB
  // por imagem em grupos = 20MB+ por conversa). UI usa `hasMedia` pra saber
  // se tem mídia e busca via /api/whatsapp/messages/[id]/media (browser cacheia).
  hasMedia?: boolean;
  mediaType?: string | null;
  // Documento (PDF, planilha...): nome e tamanho originais. O binário nunca
  // vem no JSON — o botão "Baixar" bate em /media?download=1.
  fileName?: string | null;
  fileSize?: number | null;
  // Transcrição do áudio — uso interno, nunca volta pro WhatsApp.
  transcript?: string | null;
  // Preview de link pronto do WhatsApp (title/description/host). A miniatura
  // vem do endpoint /link-thumb quando hasThumb — nunca no JSON da listagem.
  linkPreview?: {
    // `url` ausente = marcador do backfill ("essa mensagem não tem preview"),
    // guardado pra não reexaminar o payload toda rodada. A UI testa `?.url`.
    url?: string | null;
    title: string | null;
    description: string | null;
    host: string | null;
    hasThumb: boolean;
  } | null;
}

const LEAD_STATUS_COLOR: Record<string, string> = {
  NEW: "text-indigo-400 bg-indigo-500/15",
  CONTACTED: "text-blue-400 bg-blue-500/15",
  PROPOSAL: "text-yellow-400 bg-yellow-500/15",
  CLOSED: "text-green-400 bg-green-500/15",
  LOST: "text-red-400 bg-red-500/10",
};

const LEAD_STATUS_LABEL: Record<string, string> = {
  NEW: "Novo", CONTACTED: "Em Contato", PROPOSAL: "Proposta", CLOSED: "Fechado", LOST: "Perdido",
};

const INSTANCE_STATUS: Record<string, { dot: string; label: string }> = {
  CONNECTED: { dot: "bg-green-400", label: "Conectado" },
  DISCONNECTED: { dot: "bg-red-400", label: "Desconectado" },
  CONNECTING: { dot: "bg-yellow-400 animate-pulse", label: "Conectando" },
};

const INSTANCE_BADGE_COLORS = [
  "bg-violet-500/20 text-violet-300 border-violet-500/20",
  "bg-cyan-500/20 text-cyan-300 border-cyan-500/20",
  "bg-emerald-500/20 text-emerald-300 border-emerald-500/20",
  "bg-orange-500/20 text-orange-300 border-orange-500/20",
  "bg-pink-500/20 text-pink-300 border-pink-500/20",
  "bg-yellow-500/20 text-yellow-300 border-yellow-500/20",
];

function getInstanceBadgeColor(instanceName: string) {
  let hash = 0;
  for (let i = 0; i < instanceName.length; i++) hash = instanceName.charCodeAt(i) + ((hash << 5) - hash);
  return INSTANCE_BADGE_COLORS[Math.abs(hash) % INSTANCE_BADGE_COLORS.length];
}

/**
 * Imagem do chat no modelo thumb-first: renderiza a versão leve (thumb) e o
 * clique abre a CHEIA (?full=1) em nova guia — o feed nunca carrega blob
 * gigante. Se nem a thumb carregar (mídia antiga sem preview no DB e Evolution
 * sem o binário), mostra um bloco clicável que ainda tenta a cheia — a
 * informação não some silenciosamente.
 */
function ChatImage({ msgId, isOut }: { msgId: string; isOut: boolean }) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const fullUrl = `/api/whatsapp/messages/${msgId}/media?full=1`;

  if (thumbFailed) {
    return (
      <button
        type="button"
        onClick={() => window.open(fullUrl, "_blank")}
        className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border text-xs transition-colors ${
          isOut
            ? "border-indigo-300/40 text-indigo-100 hover:bg-indigo-500/30"
            : "border-[#1e2d45] text-slate-300 hover:bg-white/5"
        }`}
        title="A prévia não carregou — clique pra tentar abrir a imagem completa"
      >
        🖼️ <span className="underline underline-offset-2">Ver imagem</span>
      </button>
    );
  }

  return (
    <img
      src={`/api/whatsapp/messages/${msgId}/media`}
      alt="Imagem"
      loading="lazy"
      className="max-w-full rounded-lg max-h-64 object-contain cursor-pointer hover:opacity-90 transition-opacity"
      title="Clique pra abrir em tamanho real (nova guia)"
      onError={() => setThumbFailed(true)}
      onClick={() => window.open(fullUrl, "_blank")}
    />
  );
}

const PIPELINE_BADGE: Record<string, string> = {
  PROSPECCAO:    "text-violet-400 bg-violet-500/15",
  LEADS:         "text-blue-400 bg-blue-500/15",
  OPORTUNIDADES: "text-amber-400 bg-amber-500/15",
};
const PIPELINE_LABEL: Record<string, string> = {
  PROSPECCAO:    "🔎 Prospecção",
  LEADS:         "💬 Lead",
  OPORTUNIDADES: "💰 Oportunidade",
};
const ATTENDANCE: Record<string, { label: string; icon: string; ring: string; btn: string }> = {
  WAITING:     { label: "Aguardando",      icon: "⏳", ring: "border-yellow-500/40 bg-yellow-500/5",  btn: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30" },
  IN_PROGRESS: { label: "Em Atendimento",  icon: "💬", ring: "border-blue-500/40 bg-blue-500/5",     btn: "bg-blue-500/20 text-blue-300 border-blue-500/30" },
  RESOLVED:    { label: "Resolvido",       icon: "✅", ring: "border-green-500/40 bg-green-500/5",   btn: "bg-green-500/20 text-green-300 border-green-500/30" },
  SCHEDULED:   { label: "Agendado",        icon: "📅", ring: "border-purple-500/40 bg-purple-500/5", btn: "bg-purple-500/20 text-purple-300 border-purple-500/30" },
};

/**
 * Retorna todas as variantes normalizadas de um número brasileiro/internacional
 * para lookup no instancePhoneMap.
 *
 * Problema: Evolution API às vezes salva/envia o número com ou sem o dígito "9"
 * extra obrigatório em celulares brasileiros (DDD + 9 + 8 dígitos vs DDD + 8 dígitos).
 *
 * Exemplo: 11 9XXXX-XXXX → também tenta 11 XXXX-XXXX e vice-versa.
 */
function phoneVariants(rawDigits: string): string[] {
  const digits = rawDigits.replace(/\D/g, "");
  // Remove prefixo 55 para trabalhar na forma sem país
  const withoutCountry = digits.startsWith("55") ? digits.slice(2) : digits;
  const withCountry = "55" + withoutCountry;

  const variants = new Set<string>([digits, withoutCountry, withCountry]);

  // Aplica variante do 9 apenas para números brasileiros (DDD 2 dígitos + corpo)
  if (withoutCountry.length === 11) {
    // Tem 9 → tenta sem (DDD + 8 dígitos)
    const ddd = withoutCountry.slice(0, 2);
    const corpo = withoutCountry.slice(2);
    if (corpo.startsWith("9") && corpo.length === 9) {
      const sem9 = ddd + corpo.slice(1);         // 10 dígitos
      variants.add(sem9);
      variants.add("55" + sem9);
    }
  } else if (withoutCountry.length === 10) {
    // Sem 9 → tenta com (DDD + 9 + 8 dígitos)
    const ddd = withoutCountry.slice(0, 2);
    const corpo = withoutCountry.slice(2);       // 8 dígitos
    const com9 = ddd + "9" + corpo;              // 11 dígitos
    variants.add(com9);
    variants.add("55" + com9);
  }

  return [...variants];
}

export default function WhatsappManager({
  instances,
  isSuperAdmin,
  defaultCompanyId,
  conversations: initialConversations,
  initialHasMore = false,
  defaultPhone,
  finalStageNames = [],
  userSignature = "",
  userSignatureDefault = true,
  userName = "",
  currentUserId = "",
  canManageGamification = false,
  availableSetores = [],
  availableAtendentes = [],
  hasCrmModule = true,
  hasTicketsModule = true,
  modoAtendimento = "ATENDE",
  pipelineStages = [],
  teamNumbers = [],
  canManageVisibleInstances = false,
}: {
  instances: Instance[];
  isSuperAdmin: boolean;
  defaultCompanyId: string;
  conversations: Conversation[];
  initialHasMore?: boolean;
  defaultPhone?: string;
  finalStageNames?: string[];
  userSignature?: string;
  userSignatureDefault?: boolean;
  userName?: string;
  currentUserId?: string;
  canManageGamification?: boolean;
  availableSetores?: { id: string; name: string; companyId?: string }[];
  availableAtendentes?: { id: string; name: string; email: string; role: string; companyId?: string | null }[];
  hasCrmModule?: boolean;
  hasTicketsModule?: boolean;
  modoAtendimento?: "VISAO" | "ATENDE";
  pipelineStages?: { pipeline: string; name: string; color: string; order: number; isFinal: boolean; companyId: string }[];
  teamNumbers?: string[];
  // SUPER_ADMIN na visão global: mostra "Instâncias visíveis" nos filtros.
  canManageVisibleInstances?: boolean;
}) {
  // Toggle de assinatura por mensagem. Default vem da preferência do user
  // (Configurações → Meu Perfil): se ele desligou o default, começa desmarcado
  // mesmo tendo assinatura cadastrada.
  const [includeSignature, setIncludeSignature] = useState<boolean>(!!userSignature && userSignatureDefault);
  // Estado local de status da conversa (atualização otimista após Pegar/Finalizar)
  const [convStatusOverride, setConvStatusOverride] = useState<Map<string, ConvStatus>>(new Map());
  const [convAssigneeOverride, setConvAssigneeOverride] = useState<Map<string, { id: string; name: string } | null>>(new Map());
  const [convActionLoading, setConvActionLoading] = useState(false);
  // Toggle do painel de participantes do grupo (header limpo)
  const [showParticipants, setShowParticipants] = useState(false);
  // Override de instância de envio escolhida no menu + Ações — POR CONVERSA
  // (keyed pelo phone). Antes era um valor único global: ao trocar de
  // conversa o override vazava e o usuário respondia do número errado,
  // colocando 2 números mandando no mesmo grupo.
  // Persistido em localStorage → naturalmente POR USUÁRIO (cada atendente
  // tem seu navegador/sessão). Sobrevive a reload. Só usado em grupos
  // (conversa pessoal trava a instância).
  const SEND_INST_LS_KEY = "send_instance_by_conv";
  const [sendInstanceByConv, setSendInstanceByConv] = useState<Map<string, string>>(() => {
    if (typeof window === "undefined") return new Map();
    try {
      const raw = localStorage.getItem(SEND_INST_LS_KEY);
      if (raw) return new Map(Object.entries(JSON.parse(raw) as Record<string, string>));
    } catch { /* corrompido — começa vazio */ }
    return new Map();
  });
  // sendInstanceOverride (derivado) e o setter são declarados após selectedConv.
  // Nota: o useMemo `currentSendInstance` é declarado mais abaixo (precisa de
  // selectedConv + convMessages + groupInstanceId que são declarados depois).
  // Modal de transferência (Sprint 4) — pode transferir para setor OU atendente
  const [showTransferModal, setShowTransferModal] = useState(false);
  // Modal de transferência agora aceita combinação livre — não precisa mais
  // do toggle. Estado mantido como comentário caso queiramos atalho rápido.
  const [transferSetorId, setTransferSetorId] = useState("");
  const [transferAssigneeId, setTransferAssigneeId] = useState("");
  const [transferNote, setTransferNote] = useState("");
  const [transferring, setTransferring] = useState(false);
  const router = useRouter();

  // Paginação "carregar mais" da lista de conversas. A carga inicial (props)
  // traz as 50 mais recentes; conforme o usuário rola até o fim, puxamos as
  // próximas páginas de /api/conversations/list e acumulamos em extraConvs.
  // `conversations` (derivado) mescla initial + extra dedup por phone, então
  // todo o restante do componente continua usando `conversations` sem mudança.
  const [extraConvs, setExtraConvs] = useState<Conversation[]>([]);
  // skip = linhas CRUAS de Conversation já consumidas (page.tsx puxa 50 cruas
  // antes do filtro de instância). Por isso 50, não initialConversations.length
  // — que pode ser menor quando o filtro de setor remove conversas da página.
  const [convSkip, setConvSkip] = useState(50);
  const [convHasMore, setConvHasMore] = useState(initialHasMore);
  const [loadingMore, setLoadingMore] = useState(false);
  const conversations = useMemo(() => {
    if (extraConvs.length === 0) return initialConversations;
    const byPhone = new Map<string, Conversation>();
    for (const c of initialConversations) byPhone.set(c.phone, c);
    for (const c of extraConvs) if (!byPhone.has(c.phone)) byPhone.set(c.phone, c);
    return [...byPhone.values()];
  }, [initialConversations, extraConvs]);

  const [selectedConv, setSelectedConv] = useState<Conversation | null>(null);
  // Celular: as ações do cabeçalho (Pegar, Finalizar, IA, follow-up...) não
  // cabem na largura e empurravam o nome do contato pra fora da tela. Lá elas
  // ficam num painel que abre no botão ⋮.
  const [showHeaderActions, setShowHeaderActions] = useState(false);

  // Override de instância de envio — POR CONVERSA (derivado do Map acima).
  const sendInstanceOverride = selectedConv ? (sendInstanceByConv.get(selectedConv.phone) ?? "") : "";
  function setSendInstanceOverride(id: string) {
    if (!selectedConv) return;
    const phone = selectedConv.phone;
    setSendInstanceByConv((prev) => {
      const m = new Map(prev);
      if (id) m.set(phone, id);
      else    m.delete(phone);
      if (typeof window !== "undefined") {
        try { localStorage.setItem(SEND_INST_LS_KEY, JSON.stringify(Object.fromEntries(m))); } catch { /* quota — ignora */ }
      }
      return m;
    });
  }

  const [convMessages, setConvMessages] = useState<WaMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);

  // Convert to lead
  const [converting, setConverting] = useState(false);
  const [convertForm, setConvertForm] = useState({ name: "", status: "NEW", campaignId: "" });
  const [showConvertForm, setShowConvertForm] = useState(false);
  const [campaigns, setCampaigns] = useState<{ id: string; name: string }[]>([]);

  // Convert to ticket
  const [showTicketForm, setShowTicketForm] = useState(false);
  const [ticketForm, setTicketForm] = useState({ title: "", description: "" });
  // Acompanhamento do cliente: gerar link público + avisar no WhatsApp
  const [ticketShare, setTicketShare] = useState(true);
  // Sugestão da IA pro chamado (lê a conversa e preenche assunto + descrição)
  const [suggestingTicket, setSuggestingTicket] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [ticketNotify, setTicketNotify] = useState(true);
  const [convertingTicket, setConvertingTicket] = useState(false);
  const [ticketCreated, setTicketCreated] = useState(false);
  const [ticketError, setTicketError] = useState<string | null>(null);
  // Projeto do chamado: projetos em aberto do cliente da conversa. Com um só,
  // já vem selecionado; o chamado nasce dentro do projeto (e da lista ClickUp dele).
  type TicketEtapaOpt = { id: string; name: string | null; order: number; service: { name: string } | null };
  const [ticketProjetos, setTicketProjetos] = useState<{ id: string; name: string; service: { name: string } | null; serviceSteps: TicketEtapaOpt[] }[]>([]);
  const [ticketProjetoId, setTicketProjetoId] = useState("");
  const [ticketEtapaId, setTicketEtapaId] = useState("");
  const ticketEtapas = ticketProjetos.find((p) => p.id === ticketProjetoId)?.serviceSteps ?? [];
  // Troca de projeto: com uma etapa ativa só, já seleciona ela.
  function pickTicketProjeto(id: string, list = ticketProjetos) {
    setTicketProjetoId(id);
    const steps = list.find((p) => p.id === id)?.serviceSteps ?? [];
    setTicketEtapaId(steps.length === 1 ? steps[0].id : "");
  }
  const [loadingTicketProjetos, setLoadingTicketProjetos] = useState(false);

  // Convert to oportunidade
  const [showOportunidadeForm, setShowOportunidadeForm] = useState(false);
  const [oportunidadeForm, setOportunidadeForm] = useState({ name: "", value: "" });
  const [convertingOportunidade, setConvertingOportunidade] = useState(false);

  // Reply
  const [replyText, setReplyText] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  // Menções (@) em grupo: pares { token no texto, jid pra Evolution }.
  // A seleção é feita clicando no participante na lista do topo.
  const [pendingMentions, setPendingMentions] = useState<{ token: string; jid: string }[]>([]);
  const replyTextareaRef = useRef<HTMLTextAreaElement>(null);

  // Respostas rápidas (atalhos). O "/" no início do campo abre o picker filtrado.
  const [showQuickReplies, setShowQuickReplies] = useState(false);
  const [quickReplySlash, setQuickReplySlash] = useState("");

  // Insere o texto de uma resposta rápida. Se o campo tem só um "/atalho"
  // (gatilho do "/"), substitui tudo; senão insere no cursor.
  function insertQuickReply(text: string) {
    const ta = replyTextareaRef.current;
    const slashOnly = /^\/\S*$/.test(replyText.trim());
    if (slashOnly || !ta) {
      setReplyText(text);
    } else {
      const start = ta.selectionStart ?? replyText.length;
      const end = ta.selectionEnd ?? replyText.length;
      setReplyText(replyText.slice(0, start) + text + replyText.slice(end));
    }
    setShowQuickReplies(false);
    setQuickReplySlash("");
    setTimeout(() => {
      const t = replyTextareaRef.current;
      if (t) { t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 160) + "px"; t.focus(); }
    }, 0);
  }

  // Insere o token @<numero> no cursor e registra o participante pra menção.
  function addMention(p: { jid: string; token: string; label: string }) {
    const inserted = `@${p.token} `;
    const ta = replyTextareaRef.current;
    if (!ta) {
      setReplyText((t) => t + inserted);
    } else {
      const start = ta.selectionStart ?? replyText.length;
      const end = ta.selectionEnd ?? replyText.length;
      const next = replyText.slice(0, start) + inserted + replyText.slice(end);
      setReplyText(next);
      setTimeout(() => { ta.selectionStart = ta.selectionEnd = start + inserted.length; ta.focus(); }, 0);
    }
    setPendingMentions((prev) => prev.some((m) => m.jid === p.jid) ? prev : [...prev, { token: p.token, jid: p.jid }]);
  }
  // Citação (responder mensagem específica)
  const [replyingTo, setReplyingTo] = useState<WaMessage | null>(null);

  // Reagir (emoji) a uma mensagem — picker rápido no hover do balão
  const [reactionPickerFor, setReactionPickerFor] = useState<string | null>(null);
  const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

  // Apagar para todos no WhatsApp (mesmo efeito do app). O REGISTRO PERMANECE
  // aqui, marcado como apagada — igual ao que já fazemos quando o cliente
  // apaga: o histórico do atendimento não se perde por um clique.
  const [deleteConfirmFor, setDeleteConfirmFor] = useState<string | null>(null);
  const [deletingMsgId, setDeletingMsgId]       = useState<string | null>(null);

  async function handleDeleteMessage(msg: WaMessage) {
    setDeletingMsgId(msg.id);
    setReplyError(null);
    try {
      const res = await fetch(`/api/whatsapp/messages/${msg.id}`, { method: "DELETE" });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setConvMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, deletedAt: d.deletedAt ?? new Date().toISOString() } : m))
        );
        setDeleteConfirmFor(null);
      } else {
        setReplyError(d.error ?? "Não consegui apagar a mensagem no WhatsApp");
      }
    } catch {
      setReplyError("Não consegui apagar a mensagem no WhatsApp");
    } finally {
      setDeletingMsgId(null);
    }
  }

  // Transcrever áudio sob demanda (áudio antigo, longo, ou tentativa que
  // falhou). O recebido novo já chega transcrito pelo webhook.
  const [transcribingId, setTranscribingId] = useState<string | null>(null);

  async function handleTranscribe(msg: WaMessage) {
    setTranscribingId(msg.id);
    setReplyError(null);
    try {
      const res = await fetch(`/api/whatsapp/messages/${msg.id}/transcribe`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setConvMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, transcript: d.transcript || "(áudio sem fala reconhecível)" } : m))
        );
      } else {
        setReplyError(d.error ?? "Não consegui transcrever esse áudio");
      }
    } catch {
      setReplyError("Não consegui transcrever esse áudio");
    } finally {
      setTranscribingId(null);
    }
  }

  async function handleReact(msg: WaMessage, emoji: string) {
    setReactionPickerFor(null);
    // Toggle: se minha reação atual já é esse emoji, remove (envia vazio)
    const mine = Object.values(msg.reactions ?? {}).find((r) => r?.fromMe);
    const sendEmoji = mine?.emoji === emoji ? "" : emoji;
    const res = await fetch(`/api/whatsapp/messages/${msg.id}/react`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emoji: sendEmoji }),
    });
    if (res.ok) {
      const d = await res.json();
      setConvMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, reactions: d.reactions } : m)));
    } else {
      const d = await res.json().catch(() => ({}));
      setReplyError(d.error ?? "Não consegui enviar a reação");
    }
  }

  // Anexo de mídia (imagem) pendente pra envio. Suporta tanto file picker quanto Ctrl+V.
  // Imagem é comprimida client-side (canvas → JPEG 1920px max, 0.85 quality)
  // antes de virar base64 — economiza payload e DB sem perder qualidade aparente.
  // Agendamento de mensagens (modal de sequência + faixa de agendadas)
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [scheduledReloadKey, setScheduledReloadKey] = useState(0);
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);

  const [pendingMedia, setPendingMedia] = useState<{
    base64: string;       // sem prefixo data:...
    mimeType: string;     // "image/jpeg" após compressão, ou o MIME do documento
    previewUrl: string;   // dataURL pra <img src> (vazio em documento)
    sizeKB: number;
    // Documento (PDF, planilha...) vai inteiro, sem compressão, e precisa do
    // nome original — é ele que o cliente vê no WhatsApp.
    kind?: "image" | "document";
    fileName?: string;
    // Bytes exatos do documento — sizeKB arredonda e arquivo pequeno viraria
    // "0 B" no card.
    sizeBytes?: number;
  } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);

  // Scroll to bottom button visibility
  const [showScrollBtn, setShowScrollBtn] = useState(false);

  // Participante de grupo: editar nome / mover empresa / marcar como meu
  const [editingParticipant, setEditingParticipant] = useState<string | null>(null); // phone (só dígitos)
  const [editingParticipantJid, setEditingParticipantJid] = useState<string | null>(null); // JID original (mantém @lid, p/ menção)
  const [participantMarkMode, setParticipantMarkMode] = useState<"contact" | "mine" | null>(null);
  const [participantNames, setParticipantNames] = useState<Record<string, string>>({}); // phone → name
  const [participantCompanies, setParticipantCompanies] = useState<Record<string, { id: string; name: string }>>({});
  const [participantNameInput, setParticipantNameInput] = useState("");
  const [participantCompanySearch, setParticipantCompanySearch] = useState("");
  const [participantCompanyResults, setParticipantCompanyResults] = useState<{ id: string; name: string }[]>([]);
  const [savingParticipant, setSavingParticipant] = useState(false);
  const [markingAsMine, setMarkingAsMine] = useState(false);
  // Overrides locais: phone → instanceName (aplicados imediatamente ao marcar "é meu número")
  const [instancePhoneOverrides, setInstancePhoneOverrides] = useState<Map<string, string>>(new Map());
  // Números da equipe adicionados nesta sessão (efeito imediato nos balões, sem router.refresh)
  const [teamNumberOverrides, setTeamNumberOverrides] = useState<Set<string>>(new Set());
  const [markingAsTeam, setMarkingAsTeam] = useState(false);

  // Name editor
  const [editingName, setEditingName] = useState(false);
  const [leadName, setLeadName] = useState("");
  const [savingName, setSavingName] = useState(false);

  // Group name overrides — atualizado localmente sem precisar de router.refresh()
  const [groupNameOverrides, setGroupNameOverrides] = useState<Record<string, string>>({});
  const [refreshingGroupName, setRefreshingGroupName] = useState(false);

  // Notes / comments
  const [leadNotes, setLeadNotes] = useState<string>("");
  const [showNotesPanel, setShowNotesPanel] = useState(false);
  const [newNote, setNewNote] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Bloqueio de conversa (não sincronizar / esconder) + tela de gerenciar
  const [togglingBlock, setTogglingBlock] = useState(false);
  const [showBlockedModal, setShowBlockedModal] = useState(false);
  // Instâncias visíveis (super admin) — quais instâncias entram na visão global
  type VisibleInst = { id: string; instanceName: string; label: string | null; phone: string | null; status: string; company: { id: string; name: string } | null; hidden: boolean };
  const [showVisibleInstModal, setShowVisibleInstModal] = useState(false);
  const [visibleInstList, setVisibleInstList] = useState<VisibleInst[]>([]);
  const [loadingVisibleInst, setLoadingVisibleInst] = useState(false);
  const [savingVisibleInst, setSavingVisibleInst] = useState(false);
  async function loadVisibleInstances() {
    setLoadingVisibleInst(true);
    try {
      const res = await fetch("/api/admin/whatsapp-visibility");
      if (res.ok) setVisibleInstList(await res.json());
    } finally { setLoadingVisibleInst(false); }
  }
  async function saveVisibleInstances() {
    setSavingVisibleInst(true);
    try {
      const hiddenIds = visibleInstList.filter((i) => i.hidden).map((i) => i.id);
      const res = await fetch("/api/admin/whatsapp-visibility", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hiddenIds }),
      });
      if (res.ok) window.location.reload();
    } finally { setSavingVisibleInst(false); }
  }
  const [blockedConvs, setBlockedConvs] = useState<any[]>([]);
  const [loadingBlocked, setLoadingBlocked] = useState(false);

  // Bloqueia/desbloqueia uma conversa. Ao bloquear: some da caixa (o servidor
  // filtra) — limpamos a seleção e recarregamos a lista.
  async function handleToggleBlock(block: boolean) {
    const convId = selectedConv?.conversation?.id;
    if (!convId) return;
    setTogglingBlock(true);
    const res = await fetch(`/api/conversations/${convId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: block ? "block" : "unblock" }),
    });
    setTogglingBlock(false);
    if (res.ok) {
      setShowActionsMenu(false);
      if (block) { setSelectedConv(null); router.refresh(); }
    }
  }

  async function loadBlockedConversations() {
    setLoadingBlocked(true);
    const params = new URLSearchParams({ blocked: "1", take: "100" });
    if (isSuperAdmin && defaultCompanyId) params.set("companyId", defaultCompanyId);
    const res = await fetch(`/api/conversations/list?${params}`);
    if (res.ok) {
      const data = await res.json();
      setBlockedConvs(data.conversations ?? []);
    }
    setLoadingBlocked(false);
  }

  async function handleUnblockFromModal(convId: string) {
    const res = await fetch(`/api/conversations/${convId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "unblock" }),
    });
    if (res.ok) {
      setBlockedConvs((prev) => prev.filter((c) => c.conversation?.id !== convId));
      router.refresh();
    }
  }

  // Filters
  // Detecção de mobile (< 768px) via JS — mais confiável que breakpoints Tailwind em SSR
  const [isMobile, setIsMobile] = useState(false);
  // < 1024px é onde a barra de navegação de baixo existe (lg:hidden). Ela some
  // da frente no chat e, na lista, o espaço dela é reservado dentro da lista.
  const [isCompact, setIsCompact] = useState(false);
  useEffect(() => {
    const check = () => {
      setIsMobile(window.innerWidth < 768);
      setIsCompact(window.innerWidth < 1024);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  // Celular/tablet: desliga o padding de 64px que o LayoutShell reserva pra
  // barra de baixo (ele criava rolagem dupla nesta tela, que já tem altura
  // cheia) e, com a conversa aberta no celular, tira a barra da frente do
  // compositor. As regras moram no globals.css — aqui só ligamos a chave.
  useEffect(() => { setShowHeaderActions(false); }, [selectedConv?.phone]);

  useEffect(() => {
    const body = document.body;
    if (isCompact) body.dataset.waFullheight = "1";
    else delete body.dataset.waFullheight;
    if (isMobile && selectedConv) body.dataset.waChat = "1";
    else delete body.dataset.waChat;
    return () => {
      delete body.dataset.waFullheight;
      delete body.dataset.waChat;
    };
  }, [isCompact, isMobile, selectedConv]);

  const [search, setSearch] = useState("");
  // Conversas vindas do endpoint de busca server-side (cobre histórico além
  // das 100 mais recentes que o page.tsx carrega de cara). Indexadas por
  // phone pra dedup com a lista local.
  const [serverSearchResults, setServerSearchResults] = useState<Conversation[]>([]);
  const [serverSearchLoading, setServerSearchLoading] = useState(false);

  // Busca server-side debounced. Roda quando o usuário digita >=2 chars.
  // Resultados são mesclados em `filteredConvs` (próximo useMemo abaixo),
  // permitindo achar contato fora das 100 mais recentes que vieram do SSR.
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) { setServerSearchResults([]); setServerSearchLoading(false); return; }
    let cancelled = false;
    setServerSearchLoading(true);
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q });
        if (isSuperAdmin && defaultCompanyId) params.set("companyId", defaultCompanyId);
        const res = await fetch(`/api/conversations/search?${params.toString()}`);
        if (!res.ok) { if (!cancelled) setServerSearchResults([]); return; }
        const data = await res.json();
        if (!cancelled) setServerSearchResults((data.conversations ?? []) as Conversation[]);
      } catch {
        if (!cancelled) setServerSearchResults([]);
      } finally {
        if (!cancelled) setServerSearchLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [search, isSuperAdmin, defaultCompanyId]);

  // "Carregar mais": busca a próxima página da listagem (não roda durante busca,
  // que já cobre o histórico inteiro server-side). Dedup por phone na mescla.
  const loadMore = useCallback(async () => {
    if (loadingMore || !convHasMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ skip: String(convSkip), take: "50" });
      if (isSuperAdmin && defaultCompanyId) params.set("companyId", defaultCompanyId);
      const res = await fetch(`/api/conversations/list?${params.toString()}`);
      if (!res.ok) { setConvHasMore(false); return; }
      const data = await res.json();
      const novas = (data.conversations ?? []) as Conversation[];
      setExtraConvs((prev) => {
        const seen = new Set(prev.map((c) => c.phone));
        return [...prev, ...novas.filter((c) => !seen.has(c.phone))];
      });
      setConvSkip((s) => s + 50);
      setConvHasMore(Boolean(data.hasMore));
    } catch {
      setConvHasMore(false);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, convHasMore, convSkip, isSuperAdmin, defaultCompanyId]);

  // Observa a sentinela no fim da lista — carrega mais ao rolar até o fim.
  // Pausa enquanto há busca ativa (a busca server-side já traz o histórico).
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || !convHasMore || search.trim().length >= 2) return;
    const obs = new IntersectionObserver(
      (entries) => { if (entries[0]?.isIntersecting) loadMore(); },
      { root: convListRef.current, rootMargin: "200px" }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [convHasMore, loadMore, search]);

  const [instanceFilter, setInstanceFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  // Ocultar grupos — persiste no localStorage
  const [hideGroups, setHideGroups] = useState<boolean>(() => {
    if (typeof window !== "undefined") return localStorage.getItem("wa_hide_groups") === "1";
    return false;
  });
  function toggleHideGroups() {
    setHideGroups((prev) => {
      const next = !prev;
      if (typeof window !== "undefined") localStorage.setItem("wa_hide_groups", next ? "1" : "0");
      return next;
    });
  }

  // Atendimento
  const [attendanceStatus, setAttendanceStatus] = useState<string | null>(null);
  const [expectedReturn, setExpectedReturn] = useState<string>("");
  const [savingAttendance, setSavingAttendance] = useState(false);
  // Override local de attendanceStatus por telefone — evita sidebar desatualizada antes do router.refresh()
  const [localAttendanceOverrides, setLocalAttendanceOverrides] = useState<Map<string, string>>(new Map());

  // Tick a cada 30s para atualizar as bordas de urgência sem aguardar o router.refresh
  const [, setTick] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(iv);
  }, []);

  // Vincular prospect
  const [showLinkProspect, setShowLinkProspect] = useState(false);
  const [prospectSearch, setProspectSearch] = useState("");
  const [prospectResults, setProspectResults] = useState<{ id: string; name: string | null; phone: string; pipelineStage: string | null }[]>([]);
  const [searchingProspect, setSearchingProspect] = useState(false);
  const [linkingProspect, setLinkingProspect] = useState(false);

  // Adicionar como contato de empresa
  const [showAddCompany, setShowAddCompany] = useState(false);
  const [companySearch, setCompanySearch] = useState("");
  const [companyResults, setCompanyResults] = useState<{ id: string; name: string; segment: string | null }[]>([]);
  const [searchingCompany, setSearchingCompany] = useState(false);
  const [addContactForm, setAddContactForm] = useState({ companyId: "", companyName: "", contactName: "", role: "CONTACT" });
  const [savingContact, setSavingContact] = useState(false);
  const [creatingContactCompany, setCreatingContactCompany] = useState(false);

  // Mesclar contatos duplicados
  const [showMergePanel, setShowMergePanel] = useState(false);
  const [mergeSearch, setMergeSearch] = useState("");
  const [mergeResults, setMergeResults] = useState<{ phone: string; name: string | null }[]>([]);
  const [mergingContacts, setMergingContacts] = useState(false);

  // Nova conversa (iniciar com número novo)
  const [showNewConv, setShowNewConv] = useState(false);
  const [newConvPhone, setNewConvPhone] = useState("");
  const [newConvMsg, setNewConvMsg] = useState("");
  const [newConvInstanceId, setNewConvInstanceId] = useState("");
  const [sendingNewConv, setSendingNewConv] = useState(false);
  const [newConvError, setNewConvError] = useState<string | null>(null);

  // Cliente sugerido pra conversa sem cliente (contato/grupo cadastrado num
  // cliente, chamado, venda, nome do grupo). Um clique liga.
  const [clientSuggestion, setClientSuggestion] = useState<{ phone: string; clientId: string; clientName: string; reasons: string[]; strong: boolean } | null>(null);
  const [acceptingSuggestion, setAcceptingSuggestion] = useState(false);

  // Atribuir grupo a empresa
  const [showGroupCompany, setShowGroupCompany] = useState(false);
  const [groupCompanySearch, setGroupCompanySearch] = useState("");
  const [groupCompanyResults, setGroupCompanyResults] = useState<{ id: string; name: string; segment: string | null }[]>([]);
  const [searchingGroupCompany, setSearchingGroupCompany] = useState(false);
  const [assigningGroupCompany, setAssigningGroupCompany] = useState(false);
  const [assignGroupError, setAssignGroupError] = useState<string | null>(null);
  const [creatingGroupCompany, setCreatingGroupCompany] = useState(false);

  // Instância selecionada para responder grupos (persiste em localStorage)
  const [groupInstanceId, setGroupInstanceId] = useState<string>(() => {
    if (typeof window !== "undefined") return localStorage.getItem("group_instance_id") ?? "";
    return "";
  });
  function selectGroupInstance(id: string) {
    setGroupInstanceId(id);
    if (typeof window !== "undefined") localStorage.setItem("group_instance_id", id);
  }

  // Setores e atendentes filtrados pela empresa da conversa selecionada
  // (necessário para SuperAdmin que recebe lista de várias empresas)
  const scopedSetores = useMemo(() => {
    if (!selectedConv?.companyId) return availableSetores;
    return availableSetores.filter((s) => !s.companyId || s.companyId === selectedConv.companyId);
  }, [availableSetores, selectedConv?.companyId]);

  const scopedAtendentes = useMemo(() => {
    if (!selectedConv?.companyId) return availableAtendentes;
    return availableAtendentes.filter((a) => !a.companyId || a.companyId === selectedConv.companyId);
  }, [availableAtendentes, selectedConv?.companyId]);

  // Instância que SERÁ usada no próximo envio (replica a lógica de handleReply
  // pra exibir no placeholder e no menu + Ações).
  const currentSendInstance = useMemo(() => {
    if (!selectedConv) return null;
    const isGroup = selectedConv.phone.includes("@g.us");

    // ── Conversa PESSOAL (1:1) ──────────────────────────────────────────
    // O cliente escreveu para UM número específico. Responder por outra
    // instância abre uma conversa nova no WhatsApp do cliente (outro
    // número falando com ele). Então em 1:1 a instância é TRAVADA na que
    // recebeu as mensagens do cliente (último INBOUND). Override é ignorado.
    if (!isGroup) {
      const lastInbound = [...convMessages].reverse().find(
        (m) => m.direction === "INBOUND" && m.instance?.instanceName,
      );
      const inboundInst = lastInbound?.instance?.instanceName
        ? instances.find((i) => i.instanceName === lastInbound.instance!.instanceName)
        : null;
      const lastOutboundName = [...convMessages].reverse().find(
        (m) => m.direction === "OUTBOUND" && m.instance?.instanceName,
      )?.instance?.instanceName;
      return (
        inboundInst ??
        // Sem INBOUND identificável (ex: conversa iniciada por nós): cai na
        // última OUTBOUND, depois conectada da empresa.
        (lastOutboundName ? instances.find((i) => i.instanceName === lastOutboundName) : null) ??
        instances.find((i) => i.status === "CONNECTED" && i.company?.id === selectedConv.companyId) ??
        instances.find((i) => i.company?.id === selectedConv.companyId) ??
        null
      );
    }

    // ── Conversa de GRUPO ───────────────────────────────────────────────
    // Aqui faz sentido escolher a instância (várias podem estar no grupo).
    const lastOutbound = [...convMessages].reverse().find(
      (m) => m.direction === "OUTBOUND" && m.instance?.instanceName,
    );
    const lastInstanceName =
      lastOutbound?.instance?.instanceName ??
      (convMessages.length > 0 ? convMessages[convMessages.length - 1].instance?.instanceName : null);
    const lastUsedInThisConv = lastInstanceName
      ? instances.find((i) => i.instanceName === lastInstanceName)
      : null;
    return (
      (sendInstanceOverride ? instances.find((i) => i.id === sendInstanceOverride) : null) ??
      lastUsedInThisConv ??
      instances.find((i) => i.id === groupInstanceId) ??
      instances.find((i) => i.status === "CONNECTED" && i.company?.id === selectedConv.companyId) ??
      instances.find((i) => i.company?.id === selectedConv.companyId) ??
      null
    );
  }, [selectedConv, convMessages, instances, sendInstanceOverride, groupInstanceId]);

  // Em conversa pessoal a instância é travada (não dá pra escolher outra).
  const sendInstanceLocked = !!selectedConv && !selectedConv.phone.includes("@g.us");

  // Chamado aberto + menu de ações
  const [openTicket, setOpenTicket] = useState<{ id: string; title: string; status: string } | null>(null);
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  const actionsMenuRef = useRef<HTMLDivElement>(null);

  // Painel IA
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiIntent, setAiIntent] = useState<string | null>(null);
  const [aiSuggestedReply, setAiSuggestedReply] = useState<string | null>(null);
  const [aiLoadingSummary, setAiLoadingSummary] = useState(false);
  const [aiLoadingReply, setAiLoadingReply] = useState(false);
  // Qualificação (Bloco B): extrai dados do lead da conversa
  type AiQualifyData = {
    nome: string | null; servicoInteresse: string | null; objetivo: string | null;
    observacoes: string | null; proximoPasso: string | null; resumo: string | null;
  };
  const [aiQualify, setAiQualify] = useState<{ data: AiQualifyData; leadUpdated: boolean; hasLead: boolean } | null>(null);
  const [aiQualifyError, setAiQualifyError] = useState<string | null>(null);
  const [aiLoadingQualify, setAiLoadingQualify] = useState(false);

  useEffect(() => {
    if (!showActionsMenu) return;
    function handleClick(e: MouseEvent) {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) {
        setShowActionsMenu(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showActionsMenu]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  // Container scrollável da lista de conversas (esquerda). Usado pra fazer
  // scroll automático até o card ativo quando seleciona via link/?abrir=.
  const convListRef = useRef<HTMLDivElement>(null);
  // Sentinela no fim da lista — quando entra no viewport, carrega mais conversas.
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const selectedConvRef = useRef<Conversation | null>(null);
  const openTicketRef = useRef<{ id: string; title: string; status: string } | null>(null);
  // Flag para forçar scroll no próximo render (ao abrir conversa ou enviar mensagem)
  const forceScrollRef = useRef(false);

  // ── Paginação de mensagens ────────────────────────────────────────────────
  // Carregamos as últimas 50 mensagens ao abrir e mais 50 a cada scroll-up.
  // hasMoreMessages controla se ainda há mensagens antigas no banco.
  const MESSAGES_PAGE_SIZE = 50;
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  // Marca o próximo render como "preservar scroll" pra não pular ao prepender mensagens antigas
  const preserveScrollRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);

  // "Grudado no fim": decidido por onde o USUÁRIO deixou o scroll, não por uma
  // medição na hora do efeito. Enquanto ele está lendo mensagem antiga lá em
  // cima, nada — nem mensagem nova, nem imagem/áudio que termina de carregar e
  // muda a altura — tem o direito de puxar a conversa pro fim.
  const stickToBottomRef = useRef(true);

  function scrollToBottom(force = false) {
    const el = messagesContainerRef.current;
    if (!el) return;
    if (force) stickToBottomRef.current = true;
    if (force || stickToBottomRef.current) {
      // Scroll direto no container (evita scrollIntoView scrollar o body/page errado)
      el.scrollTop = el.scrollHeight;
    }
  }

  function handleMessagesScroll() {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBtn(distFromBottom > 200);
    // Saiu do fim = está lendo o histórico. Isso também desarma o "pin" dos
    // primeiros 700ms da abertura: subir a conversa logo depois de abrir não
    // pode ser desfeito por um timer.
    stickToBottomRef.current = distFromBottom < 120;

    // Scroll perto do topo (< 100px) e ainda há mensagens antigas → carrega mais
    if (el.scrollTop < 100 && hasMoreMessages && !loadingOlderMessages) {
      loadOlderMessages();
    }
  }

  // Carrega mais 50 mensagens ANTERIORES à mais antiga já visível.
  // Usa preserveScrollRef pra que o usuário não perca a posição visual.
  async function loadOlderMessages() {
    const conv = selectedConvRef.current;
    if (!conv || convMessages.length === 0) return;
    if (loadingOlderMessages || !hasMoreMessages) return;

    const oldest = convMessages[0];
    const el = messagesContainerRef.current;
    setLoadingOlderMessages(true);
    try {
      const params = new URLSearchParams({
        phone: conv.phone,
        limit: String(MESSAGES_PAGE_SIZE),
        before: new Date(oldest.receivedAt).toISOString(),
      });
      if (conv.companyId) params.set("companyId", conv.companyId);

      const res = await fetch(`/api/whatsapp/messages?${params}`);
      if (!res.ok) return;
      const data = await res.json();
      const older: WaMessage[] = data.messages ?? [];

      if (older.length === 0) {
        setHasMoreMessages(false);
        return;
      }

      // Agenda preservação de scroll antes de atualizar state
      if (el) preserveScrollRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
      setConvMessages((prev) => {
        // Dedup por id (caso uma mensagem volte por edge cases)
        const existingIds = new Set(prev.map((m) => m.id));
        const merged = [...older.filter((m) => !existingIds.has(m.id)), ...prev];
        return merged;
      });
      setHasMoreMessages(Boolean(data.hasMore));
    } finally {
      setLoadingOlderMessages(false);
    }
  }

  useEffect(() => {
    const force = forceScrollRef.current;
    forceScrollRef.current = false;
    const preserve = preserveScrollRef.current;
    preserveScrollRef.current = null;

    if (preserve) {
      // Acabamos de prepender mensagens antigas — manter posição visual do usuário.
      // Diferença de altura = quanto o scroll precisa descer pra ficar onde estava.
      requestAnimationFrame(() => {
        const el = messagesContainerRef.current;
        if (!el) return;
        const heightDelta = el.scrollHeight - preserve.prevHeight;
        el.scrollTop = preserve.prevTop + heightDelta;
      });
      return;
    }

    if (force) {
      // Ao abrir conversa: imagens/áudios carregam DEPOIS do 1º layout e
      // mudam scrollHeight — um único rAF deixava a conversa "quase" no fim.
      // Reaplica o scroll algumas vezes nos ms seguintes pra garantir o fundo.
      stickToBottomRef.current = true;
      const pin = () => {
        // Se o usuário já subiu a conversa nesse meio tempo, o pin desiste.
        if (!stickToBottomRef.current) return;
        const el = messagesContainerRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      };
      requestAnimationFrame(pin);
      const timers = [60, 150, 350, 700].map((ms) => setTimeout(pin, ms));
      // Cancela se trocar de conversa nesse meio tempo
      return () => timers.forEach(clearTimeout);
    } else {
      scrollToBottom(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convMessages]);

  useEffect(() => {
    selectedConvRef.current = selectedConv;
  }, [selectedConv]);

  // Alimenta o leadNotes (string que o parser monta as bolhas amarelas).
  //
  // Fontes:
  //   - ConversationNote (canon) — fetch de /api/conversations/:id/notes.
  //     Funciona em grupos sem Lead. É onde notas novas vão.
  //   - Lead.notes (legado) — usado apenas pra entradas que NÃO existem em
  //     ConversationNote. Em particular: 📅 agendamentos (que o backend
  //     do schedule grava só no Lead) e notas antigas pré-deploy.
  //
  // Cuidado importante:
  //   - O endpoint POST /api/conversations/:id/notes escreve nas DUAS tabelas
  //     quando há Lead. Dedupe por body evita o card aparecer em duplicado.
  //   - leadNotes persiste no estado entre trocas de conversa — sem o reset
  //     imediato, o card de uma conv vazava pra outra até o fetch terminar.
  useEffect(() => {
    const convId = selectedConv?.conversation?.id;
    const legacyRaw = selectedConv?.lead?.notes ?? "";
    if (!convId) {
      setLeadNotes(legacyRaw);
      return;
    }
    // Reset imediato — evita que notas da conv anterior continuem visíveis
    // enquanto o fetch novo está em voo.
    setLeadNotes(legacyRaw);

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/conversations/${convId}/notes`);
        if (!res.ok) return;
        const rows: { body: string; authorName: string | null; createdAt: string }[] = await res.json();

        // Set de bodies (trim) já presentes em ConversationNote — usado pra
        // descartar duplicatas no Lead.notes legado.
        const cnBodies = new Set(rows.map((n) => n.body.trim()));

        // Formata ConversationNote como string legado (parser não muda).
        const cnFormatted = rows.map((n) => {
          const d = new Date(n.createdAt);
          const dd = String(d.getDate()).padStart(2, "0");
          const mm = String(d.getMonth() + 1).padStart(2, "0");
          const yy = String(d.getFullYear() % 100).padStart(2, "0");
          const hh = String(d.getHours()).padStart(2, "0");
          const mi = String(d.getMinutes()).padStart(2, "0");
          const author = n.authorName ?? "Usuário";
          return `[${dd}/${mm}/${yy} ${hh}:${mi}] ${n.body} — ${author}`;
        });

        // Filtra Lead.notes: mantém só entries que NÃO estão em ConversationNote.
        // Cobre dois casos:
        //   1) Notas antigas pré-deploy (existem só no Lead.notes).
        //   2) Agendamentos 📅: o backend escreve nas duas tabelas, então
        //      manter os dois geraria card duplicado — aqui descartamos a
        //      versão Lead.notes (sem autor) e mostramos só a do
        //      ConversationNote (com autor).
        const legacyEntries = legacyRaw
          ? legacyRaw.split(/\n\n+/).filter((entry) => {
              if (!entry.trim()) return false;
              // Extrai o body removendo "[data]" do início e " — autor" do fim.
              const m = entry.match(/^\[.+?\]\s*([\s\S]*)$/);
              const afterDate = m ? m[1] : entry;
              const bodyOnly = afterDate.replace(/\s+—\s+[^—]+$/, "").trim();
              return !cnBodies.has(bodyOnly);
            })
          : [];

        const merged = [...cnFormatted, ...legacyEntries].join("\n\n");
        if (!cancelled) setLeadNotes(merged);
      } catch {
        /* mantém o reset com legacyRaw que já fizemos antes do await */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedConv?.conversation?.id, selectedConv?.lead?.notes]);

  // Quando uma conversa é selecionada (especialmente via /whatsapp?abrir=PHONE),
  // garante que o card dela na lista esquerda fica visível. Sem isso, abrir uma
  // conversa por link pode deixar o card escondido fora do viewport.
  useEffect(() => {
    if (!selectedConv) return;
    const container = convListRef.current;
    if (!container) return;
    // requestAnimationFrame: aguarda o DOM atualizar (filteredConvs renderiza)
    // antes de procurar o card. Sem isso, o querySelector pode achar nada.
    const raf = requestAnimationFrame(() => {
      const card = container.querySelector<HTMLElement>(
        `[data-conv-phone="${CSS.escape(selectedConv.phone)}"]`
      );
      if (card) {
        card.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedConv?.phone]);

  // Sugestão de cliente pra conversa sem cliente.
  useEffect(() => {
    setClientSuggestion(null);
    if (!selectedConv || selectedConv.companyContact?.company) return;
    const phone = selectedConv.phone;
    let cancel = false;
    const params = new URLSearchParams({ phone });
    if (selectedConv.companyId) params.set("companyId", selectedConv.companyId);
    fetch(`/api/whatsapp/conversation-client?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancel || !d?.suggestion) return;
        setClientSuggestion({ phone, ...d.suggestion });
      })
      .catch(() => {});
    return () => { cancel = true; };
  }, [selectedConv?.phone, selectedConv?.companyContact?.company?.id]);

  async function linkSelectedConvToClient(clientId: string, extra: { name?: string | null; role?: string } = {}) {
    if (!selectedConv) return false;
    const res = await fetch("/api/whatsapp/conversation-client", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: selectedConv.phone, companyId: selectedConv.companyId, clientCompanyId: clientId, ...extra }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error ?? "Erro ao ligar ao cliente");
      return false;
    }
    const { contact } = await res.json();
    setSelectedConv((prev) => prev && prev.phone === selectedConv.phone
      ? { ...prev, companyContact: { id: contact.id, name: contact.name, role: contact.role, hasAccess: contact.hasAccess, company: contact.company } }
      : prev);
    setClientSuggestion(null);
    router.refresh();
    return true;
  }

  async function acceptClientSuggestion() {
    if (!clientSuggestion) return;
    setAcceptingSuggestion(true);
    await linkSelectedConvToClient(clientSuggestion.clientId);
    setAcceptingSuggestion(false);
  }

  // Mantém o chip de status do header sincronizado com a lista atualizada do server.
  // Sem isso, "Pegar/Finalizar/Reabrir" no header ficava com valor diferente do
  // chip da lista (que recebe dados frescos via router.refresh).
  useEffect(() => {
    if (!selectedConv) return;
    const updated = conversations.find(
      (c) => c.phone === selectedConv.phone && c.companyId === selectedConv.companyId
    );
    if (!updated?.conversation) return;
    const cur = selectedConv.conversation;
    const next = updated.conversation;
    // Atualiza só se realmente mudou — evita loop de render.
    const drift =
      !cur ||
      cur.status     !== next.status ||
      cur.assigneeId !== next.assigneeId ||
      cur.setorId    !== next.setorId ||
      cur.unreadCount !== next.unreadCount;
    if (drift) {
      setSelectedConv((prev) => prev ? { ...prev, conversation: next } : prev);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversations]);

  useEffect(() => {
    openTicketRef.current = openTicket;
  }, [openTicket]);

  // Auto-refresh every 5 seconds — só com a aba visível. Aba esquecida em
  // segundo plano ficava refazendo a lista inteira no servidor a cada 5s, o dia
  // todo; ao voltar pra aba a atualização roda na hora.
  useEffect(() => {
    let running = false;
    const tick = async () => {
      if (document.hidden || running) return;
      running = true;
      try {
      router.refresh();
      const conv = selectedConvRef.current;
      if (!conv) return;

      const msgParams = new URLSearchParams({
        phone: conv.phone,
        limit: String(MESSAGES_PAGE_SIZE),
      });
      if (conv.companyId) msgParams.set("companyId", conv.companyId);

      // Estratégia dupla para o chamado:
      // 1) busca por phone (descobre ticket novo)
      // 2) se já tem ticket aberto, verifica o status diretamente pelo ID
      //    (cobre casos onde o ticket não tem phone salvo ou phone diferente)
      const ticketParams = new URLSearchParams({ phone: conv.phone, openOnly: "true" });
      if (conv.companyId) ticketParams.set("companyId", conv.companyId);
      const currentTicketId = openTicketRef.current?.id;

      const fetches: Promise<Response>[] = [
        fetch(`/api/whatsapp/messages?${msgParams}`),
        fetch(`/api/tickets?${ticketParams}`),
      ];
      if (currentTicketId) fetches.push(fetch(`/api/tickets/${currentTicketId}`));
      if (conv.lead?.id)   fetches.push(fetch(`/api/leads/${conv.lead.id}`));

      const results = await Promise.all(fetches);
      const [msgsRes, ticketsRes, ...rest] = results;
      const ticketByIdRes = currentTicketId ? rest[0] : undefined;
      const leadRes       = currentTicketId ? rest[1] : rest[0];

      if (msgsRes.ok) {
        const data = await msgsRes.json();
        // Resposta paginada = { messages, hasMore }; legacy = array puro
        const fresh: WaMessage[] = Array.isArray(data) ? data : (data.messages ?? []);
        // Merge inteligente: preserva mensagens antigas já carregadas via scroll-up
        // e adiciona novas mensagens vindas do auto-refresh.
        setConvMessages((prev) => {
          const byId = new Map<string, WaMessage>();
          for (const m of prev)  byId.set(m.id, m);
          for (const m of fresh) byId.set(m.id, m); // sobrescreve (atualiza ack, hasMedia, etc.)
          return Array.from(byId.values()).sort(
            (a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime()
          );
        });
      }

      // Atualiza chamado: usa o resultado por ID se disponível (mais confiável)
      if (ticketByIdRes?.ok) {
        const t = await ticketByIdRes.json();
        const isFinal = t.status === "RESOLVED" || t.status === "CLOSED";
        setOpenTicket(isFinal ? null : { id: t.id, title: t.title, status: t.status });
      } else if (ticketsRes.ok) {
        const tickets = await ticketsRes.json();
        setOpenTicket(tickets[0] ?? null);
      }

      // Atualiza pipeline/stage/attendanceStatus do lead sem fechar a conversa
      if (leadRes?.ok) {
        const updatedLead = await leadRes.json();
        setSelectedConv((prev) => {
          if (!prev || !updatedLead) return prev;
          return {
            ...prev,
            lead: {
              ...prev.lead,
              ...updatedLead,
              notes: updatedLead.notes ?? prev.lead?.notes ?? null,
            },
          };
        });
      }
      } catch { /* rede caiu — tenta de novo no próximo ciclo */ } finally {
        running = false;
      }
    };
    const interval = setInterval(tick, 5000);
    const onVisible = () => { if (!document.hidden) void tick(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(interval); document.removeEventListener("visibilitychange", onVisible); };
  }, [router]);

  // Auto-sync: se alguma instância está em CONNECTING mas a Evolution já reconectou,
  // consulta o status real via API após 12 s e atualiza o banco + UI
  useEffect(() => {
    const connecting = instances.filter((i) => i.status === "CONNECTING");
    if (connecting.length === 0) return;
    const timer = setTimeout(async () => {
      await Promise.all(connecting.map((inst) =>
        fetch(`/api/whatsapp/${inst.id}/sync`, { method: "POST" }).catch(() => {})
      ));
      router.refresh();
    }, 12_000);
    return () => clearTimeout(timer);
  }, [instances, router]);

  // Auto-abrir conversa quando vindo do CRM via ?abrir=PHONE.
  // A lista inicial traz só as ~50 conversas mais recentes. Se o telefone do
  // lead não está entre elas (conversa antiga), busca no histórico completo via
  // /search, injeta em serverSearchResults (pra aparecer na lista) e abre —
  // senão o link "Abrir no LeadHub" falha em silêncio pra conversas fora do top 50.
  useEffect(() => {
    if (!defaultPhone) return;
    let cancelled = false;
    (async () => {
      const local = conversations.find((c) => c.phone === defaultPhone);
      if (local) { loadConversation(local); return; }
      try {
        const params = new URLSearchParams({ q: defaultPhone });
        if (isSuperAdmin && defaultCompanyId) params.set("companyId", defaultCompanyId);
        const res = await fetch(`/api/conversations/search?${params}`);
        if (!res.ok) return;
        const data = await res.json();
        const hit = (data.conversations as Conversation[] | undefined)?.find(
          (c) => c.phone === defaultPhone,
        );
        if (cancelled || !hit) return;
        setServerSearchResults((prev) =>
          prev.some((c) => c.phone === hit.phone) ? prev : [hit, ...prev],
        );
        loadConversation(hit);
      } catch {
        /* silencioso — se a busca falhar, o usuário ainda pode achar na lista */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Unique instances that appear in conversations (for filter)
  const conversationInstances = useMemo(() => {
    const names = conversations
      .filter((c) => !(!isSuperAdmin && defaultCompanyId && c.companyId !== defaultCompanyId))
      .map((c) => c.lastMsg?.instance?.instanceName)
      .filter(Boolean) as string[];
    return [...new Set(names)];
  }, [conversations, isSuperAdmin, defaultCompanyId]);

  // Filtered conversations.
  // Quando há busca server-side ativa, mescla os resultados (dedup por phone)
  // antes de filtrar — assim contatos que não estão nas 100 conversas mais
  // recentes do SSR também aparecem ao digitar nome/telefone na busca.
  const filteredConvs = useMemo(() => {
    const base = (() => {
      if (serverSearchResults.length === 0) return conversations;
      const byPhone = new Map<string, Conversation>();
      for (const c of conversations) byPhone.set(c.phone, c);
      for (const c of serverSearchResults) if (!byPhone.has(c.phone)) byPhone.set(c.phone, c);
      return [...byPhone.values()];
    })();

    // Quem o servidor devolveu JÁ casou com o termo (ele procura no histórico
    // inteiro, por nome e por telefone). O filtro de texto daqui é só pra dar
    // resposta instantânea na lista já carregada — não pode derrubar achado do
    // servidor, senão buscar "(44) 9926-9664" não encontra nada.
    const doServidor = new Set(serverSearchResults.map((c) => c.phone));

    // Telefone digitado em qualquer formato → dígitos + variações de DDI/9.
    const qDigits = search.replace(/\D/g, "");
    const termosTelefone = phoneSearchVariants(qDigits);
    return base.filter((c) => {
      // Filtro de empresa (client-side, defesa contra dados misturados no refresh)
      if (!isSuperAdmin && defaultCompanyId && c.companyId !== defaultCompanyId) return false;

      // Ocultar grupos
      if (hideGroups && c.phone.includes("@g.us")) return false;

      // Busca por texto (o que veio do servidor passa direto — já casou lá)
      if (search && !doServidor.has(c.phone)) {
        const q = search.toLowerCase();
        const convDigits = c.phone.replace(/\D/g, "");
        const matchName = c.lead?.name?.toLowerCase().includes(q) || c.companyContact?.name?.toLowerCase().includes(q);
        const matchPhone =
          c.phone.toLowerCase().includes(q) ||
          termosTelefone.some((t) => convDigits.includes(t));
        const matchCompany = c.companyContact?.company?.name.toLowerCase().includes(q);
        if (!matchName && !matchPhone && !matchCompany) return false;
      }
      // Filtro de instância
      if (instanceFilter && c.lastMsg?.instance?.instanceName !== instanceFilter) return false;

      // Filtros de status — agora baseados em Conversation.status (Sprint 3)
      // URGENT     → status PENDING (SLA estourou via job de cron)
      // UNANSWERED → status OPEN ou PENDING (cliente esperando)
      // IN_PROGRESS → status IN_PROGRESS
      // RESOLVED   → status CLOSED
      // SCHEDULED  → lead com expectedReturnAt definido (orthogonal ao status)
      if (statusFilter) {
        const overrideStatus = convStatusOverride.get(c.phone);
        const cStatus: ConvStatus | undefined = (overrideStatus ?? c.conversation?.status) as ConvStatus | undefined;
        const hasReturn = !!c.lead?.expectedReturnAt;

        // Atendente atual e atribuição (resolve override local)
        const assigneeFromOverride = convAssigneeOverride.get(c.phone);
        const assigneeId = convAssigneeOverride.has(c.phone)
          ? assigneeFromOverride?.id ?? null
          : c.conversation?.assigneeId ?? null;
        const setorId = c.conversation?.setorId ?? null;

        switch (statusFilter) {
          case "URGENT":      if (cStatus !== "PENDING") return false; break;
          case "UNANSWERED":  if (cStatus !== "OPEN" && cStatus !== "PENDING") return false; break;
          case "IN_PROGRESS": if (cStatus !== "IN_PROGRESS") return false; break;
          case "RESOLVED":    if (cStatus !== "CLOSED") return false; break;
          case "SCHEDULED":   if (!hasReturn) return false; break;
          // IA: a última resposta nossa foi do agente de IA e ninguém humano
          // assumiu ainda (conversa não fechada) → precisa de atenção.
          case "AI":          if (!c.lastOutboundByAI || cStatus === "CLOSED") return false; break;
          case "CLIENTS":     if (!c.companyContact?.company) return false; break;
          case "NO_LEAD":     if (c.lead?.pipeline) return false; break;
          // Minhas conversas: atribuídas a mim e ainda abertas (não fechadas)
          case "MINE":        if (assigneeId !== currentUserId || cStatus === "CLOSED") return false; break;
          // Sem depto ou responsável: nem setor nem atendente, e não fechada
          case "UNASSIGNED":  if ((assigneeId || setorId) || cStatus === "CLOSED") return false; break;
        }
      }
      return true;
    });
  }, [conversations, serverSearchResults, search, instanceFilter, statusFilter, convStatusOverride, hideGroups, isSuperAdmin, defaultCompanyId]);

  // Contagem por filtro de status (para mostrar badges nos chips)
  // ─── Fotos de perfil (contato / grupo) ─────────────────────────────────────
  // Buscadas sob demanda pelas conversas que estão na tela, em lotes pequenos,
  // e cacheadas no banco (Conversation.avatarUrl) — cada consulta é um
  // round-trip ao WhatsApp, e a caixa tem centenas de conversas. `avatarAsked`
  // garante uma pergunta por conversa por sessão.
  const [avatarByPhone, setAvatarByPhone] = useState<Record<string, string | null>>({});
  const avatarAsked = useRef<Set<string>>(new Set());

  useEffect(() => {
    // A conversa aberta entra na frente — ela pode estar fora das 40 primeiras
    // da lista (busca, rolagem) e é onde a foto mais aparece.
    const candidates = [
      ...(selectedConv ? [selectedConv.phone] : []),
      ...filteredConvs.slice(0, 40).map((c) => c.phone),
    ];
    const pending = [...new Set(candidates)].filter((p) => !avatarAsked.current.has(p));
    if (pending.length === 0) return;
    for (const p of pending) avatarAsked.current.add(p);

    let alive = true;
    (async () => {
      for (let i = 0; i < pending.length; i += 12) {
        try {
          const res = await fetch("/api/whatsapp/avatars", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phones: pending.slice(i, i + 12) }),
          });
          if (!res.ok) continue;
          const d = await res.json();
          if (!alive) return;
          if (d?.avatars) setAvatarByPhone((prev) => ({ ...prev, ...d.avatars }));
        } catch {
          // foto é enfeite — falha silenciosa, as iniciais continuam lá
        }
      }
    })();
    return () => { alive = false; };
  }, [filteredConvs, selectedConv]);

  // Força a releitura da foto no WhatsApp (clique na foto do cabeçalho) —
  // serve quando o contato/grupo trocou a imagem e a nossa está velha.
  const [refreshingAvatar, setRefreshingAvatar] = useState(false);
  // Muda a cada atualização forçada — entra na URL da imagem pra furar o cache
  // do navegador (o proxy manda guardar por 30 min).
  const [avatarBust, setAvatarBust] = useState(0);
  async function refreshAvatar(phone: string) {
    setRefreshingAvatar(true);
    try {
      const res = await fetch("/api/whatsapp/avatars", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phones: [phone], force: true }),
      });
      if (res.ok) {
        const d = await res.json();
        if (d?.avatars) setAvatarByPhone((prev) => ({ ...prev, ...d.avatars }));
        setAvatarBust(Date.now());
      }
    } catch {
      // sem drama: a foto antiga (ou as iniciais) continua na tela
    } finally {
      setRefreshingAvatar(false);
    }
  }

  const filterCounts = useMemo(() => {
    const counts: Record<string, number> = {
      URGENT: 0, UNANSWERED: 0, IN_PROGRESS: 0, RESOLVED: 0, SCHEDULED: 0,
      CLIENTS: 0, NO_LEAD: 0, MINE: 0, UNASSIGNED: 0, AI: 0,
    };
    for (const c of conversations) {
      // Respeita filtro de empresa client-side
      if (!isSuperAdmin && defaultCompanyId && c.companyId !== defaultCompanyId) continue;
      const overrideStatus = convStatusOverride.get(c.phone);
      const cStatus: ConvStatus | undefined = (overrideStatus ?? c.conversation?.status) as ConvStatus | undefined;
      const hasReturn = !!c.lead?.expectedReturnAt;

      const assigneeFromOverride = convAssigneeOverride.get(c.phone);
      const assigneeId = convAssigneeOverride.has(c.phone)
        ? assigneeFromOverride?.id ?? null
        : c.conversation?.assigneeId ?? null;
      const setorId = c.conversation?.setorId ?? null;
      const isClosed = cStatus === "CLOSED";

      if (cStatus === "PENDING")     counts.URGENT++;
      if (cStatus === "OPEN" || cStatus === "PENDING") counts.UNANSWERED++;
      if (cStatus === "IN_PROGRESS") counts.IN_PROGRESS++;
      if (cStatus === "CLOSED")      counts.RESOLVED++;
      if (hasReturn)                 counts.SCHEDULED++;
      if (c.lastOutboundByAI && !isClosed) counts.AI++;
      if (c.companyContact?.company) counts.CLIENTS++;
      if (!c.lead?.pipeline)         counts.NO_LEAD++;
      if (!isClosed && assigneeId === currentUserId) counts.MINE++;
      if (!isClosed && !assigneeId && !setorId)      counts.UNASSIGNED++;
    }
    return counts;
  }, [conversations, convStatusOverride, convAssigneeOverride, isSuperAdmin, defaultCompanyId, currentUserId]);

  // Mapa phone → instanceName para identificar "nossos números" em grupos.
  // Indexa TODAS as variantes (com/sem 55, com/sem o 9 extra) para cobrir inconsistências
  // entre como a Evolution salva o número da instância e como envia o participantPhone.
  const instancePhoneMap = useMemo(() => {
    const map = new Map<string, string>(); // variante → instanceName
    for (const inst of instances) {
      if (inst.phone) {
        for (const v of phoneVariants(inst.phone)) {
          map.set(v, inst.instanceName);
        }
      }
    }
    // Aplica overrides locais (definidos ao clicar "É meu número") — efeito imediato sem aguardar router.refresh
    for (const [phone, instanceName] of instancePhoneOverrides) {
      for (const v of phoneVariants(phone)) {
        map.set(v, instanceName);
      }
    }
    return map;
  }, [instances, instancePhoneOverrides]);

  // Mapa instanceName (slug técnico) → label amigável que o usuário digitou.
  // A UI mostra o label; cai no slug só se a instância não tiver label.
  const instanceLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const inst of instances) {
      if (inst.label && inst.label.trim()) map.set(inst.instanceName, inst.label.trim());
    }
    return map;
  }, [instances]);
  const instDisplay = useCallback(
    (name: string | null | undefined) => (name ? (instanceLabelMap.get(name) ?? name) : ""),
    [instanceLabelMap],
  );

  // Set com todas as variantes dos "números da equipe" (nossos, mas sem instância).
  // Vem do servedor (prop) + adições locais desta sessão.
  const teamNumberSet = useMemo(() => {
    const set = new Set<string>();
    const addAll = (n: string) => { for (const v of phoneVariants(n)) set.add(v); };
    for (const n of teamNumbers) addAll(n);
    for (const n of teamNumberOverrides) addAll(n);
    return set;
  }, [teamNumbers, teamNumberOverrides]);

  // Mapa phone normalizado → nome vindo do pushName (preenchido ao carregar mensagens do grupo)
  // JIDs dos participantes conhecidos do grupo (histórico da conversa) — usado
  // pra cruzar com receiptsByUser e apontar QUEM está sem recibo de entrega.
  const groupParticipantJids = useMemo(() => {
    const set = new Set<string>();
    for (const m of convMessages) if (m.participantPhone) set.add(m.participantPhone);
    return [...set];
  }, [convMessages]);

  const pushNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const msg of convMessages) {
      if (msg.participantPhone && msg.participantName) {
        const raw = msg.participantPhone.replace("@s.whatsapp.net", "").replace(/\D/g, "");
        const norm = raw.replace(/^55/, "");
        if (!map.has(norm)) map.set(norm, msg.participantName);
        if (!map.has(raw))  map.set(raw,  msg.participantName);
      }
    }
    return map;
  }, [convMessages]);

  function resolveParticipant(participantPhone: string | null, pushName?: string | null): { isOurs: boolean; isInstance: boolean; isTeam: boolean; label: string; rawNorm: string } | null {
    if (!participantPhone) return null;
    const raw = participantPhone.replace("@s.whatsapp.net", "").replace(/\D/g, "");
    const norm = raw.replace(/^55/, "");

    // Tenta todas as variantes (com/sem 55, com/sem 9 extra) para encontrar a instância
    const allVariants = phoneVariants(raw);
    const instanceName = allVariants.reduce<string | undefined>((found, v) => found ?? instancePhoneMap.get(v), undefined);
    if (instanceName) return { isOurs: true, isInstance: true, isTeam: false, label: instanceName, rawNorm: norm };

    // Número da equipe (nosso, mas sem instância): é nosso lado, mas mostramos o
    // nome/telefone da pessoa (não um nome de conexão).
    const isTeam = allVariants.some((v) => teamNumberSet.has(v));

    // Prioridade de nome: nome salvo manualmente > pushName da Evolution > número formatado
    const savedName = participantNames[norm] ?? participantNames[raw];
    const evolutionName = pushName ?? pushNameMap.get(norm) ?? pushNameMap.get(raw);
    let display: string;
    if (savedName) {
      display = savedName;
    } else if (evolutionName) {
      display = evolutionName;
    } else if (norm.length >= 10 && norm.length <= 11) {
      // Brasileiro: (DDD) XXXXX-XXXX
      display = norm.replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");
    } else if (norm.length > 11) {
      // Internacional longo: mostra só últimos 9 dígitos precedidos de "..."
      display = "…" + norm.slice(-9).replace(/(\d{4,5})(\d{4})$/, "$1-$2");
    } else {
      display = norm;
    }
    return { isOurs: isTeam, isInstance: false, isTeam, label: display, rawNorm: norm };
  }

  // (menção @ agora é feita clicando no participante na lista do topo — ver
  //  o bloco de "participantes do grupo" no header, que usa addMention)

  // Cor estável por participante (hash do telefone → paleta)
  function getParticipantColor(phone: string): string {
    const palette = [
      "text-cyan-400", "text-emerald-400", "text-violet-400",
      "text-orange-400", "text-pink-400", "text-yellow-400",
      "text-blue-400",  "text-teal-400",  "text-rose-400",
    ];
    let h = 0;
    for (let i = 0; i < phone.length; i++) h = (Math.imul(31, h) + phone.charCodeAt(i)) | 0;
    return palette[Math.abs(h) % palette.length];
  }

  // Ações de status da Conversation (Sprint 3)
  // action: "take" → atendente pega a conversa
  //         "close" → finaliza
  //         "reopen" → reabre uma fechada
  async function handleConvAction(conversationId: string | undefined, action: "take" | "close" | "reopen") {
    if (!conversationId || !selectedConv) return;
    setConvActionLoading(true);
    try {
      const res = await fetch(`/api/conversations/${conversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        const data = await res.json();
        // Atualização otimista local
        setConvStatusOverride((prev) => {
          const m = new Map(prev);
          m.set(selectedConv.phone, data.status);
          return m;
        });
        if (action === "take") {
          setConvAssigneeOverride((prev) => {
            const m = new Map(prev);
            m.set(selectedConv.phone, { id: currentUserId, name: userName });
            return m;
          });
        }
        // Reflete no objeto selecionado (para o header reagir imediatamente)
        if (selectedConv.conversation) {
          setSelectedConv({
            ...selectedConv,
            conversation: {
              ...selectedConv.conversation,
              status: data.status,
              ...(action === "take" ? { assigneeId: currentUserId, assignee: { id: currentUserId, name: userName } } : {}),
            },
          });
        }
        router.refresh();
      }
    } finally {
      setConvActionLoading(false);
    }
  }

  // Liga/desliga gamificação da conversa (admin only — grupos internos não pontuam).
  async function toggleGamification() {
    const conv = selectedConv?.conversation;
    if (!conv) return;
    const next = !conv.excludeFromGamification;
    setConvActionLoading(true);
    try {
      const res = await fetch(`/api/conversations/${conv.id}`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ excludeFromGamification: next }),
      });
      if (res.ok) {
        setSelectedConv((prev) => prev?.conversation
          ? { ...prev, conversation: { ...prev.conversation, excludeFromGamification: next } }
          : prev);
        router.refresh();
      }
    } finally {
      setConvActionLoading(false);
    }
  }

  // Liga/desliga o agente de IA autônomo NESTA conversa.
  // OFF = desligado manual (não volta nem quando a conversa reabre);
  // ACTIVE = bot volta a responder.
  async function toggleAiMode() {
    const conv = selectedConv?.conversation;
    if (!conv) return;
    const next = conv.aiMode === "ACTIVE" ? "OFF" : "ACTIVE";
    setConvActionLoading(true);
    try {
      const res = await fetch(`/api/conversations/${conv.id}`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ aiMode: next }),
      });
      if (res.ok) {
        setSelectedConv((prev) => prev?.conversation
          ? { ...prev, conversation: { ...prev.conversation, aiMode: next } }
          : prev);
        router.refresh();
      }
    } finally {
      setConvActionLoading(false);
    }
  }

  // Pedido manual de follow-up: o atendente mandou e o contato sumiu — em vez
  // de lembrar sozinho, marca aqui e o agente cobra quando a etapa vencer.
  async function toggleFollowUpRequest() {
    const conv = selectedConv?.conversation;
    if (!conv) return;
    const asking = !conv.followUpRequestedAt;
    setConvActionLoading(true);
    try {
      const res = await fetch(`/api/conversations/${conv.id}`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ action: asking ? "requestFollowUp" : "cancelFollowUp" }),
      });
      if (res.ok) {
        setSelectedConv((prev) => prev?.conversation
          ? { ...prev, conversation: { ...prev.conversation, followUpRequestedAt: asking ? new Date().toISOString() : null } }
          : prev);
        router.refresh();
      }
    } finally {
      setConvActionLoading(false);
    }
  }

  // Conclui o atendimento de IA: zera o contexto do agente (a próxima mensagem
  // do contato inicia um ciclo NOVO — re-saudação/qualificação) e rearma o bot.
  async function concludeAi() {
    const conv = selectedConv?.conversation;
    if (!conv) return;
    setConvActionLoading(true);
    try {
      const res = await fetch(`/api/conversations/${conv.id}`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ action: "concludeAi" }),
      });
      if (res.ok) {
        setSelectedConv((prev) => prev?.conversation
          ? { ...prev, conversation: { ...prev.conversation, aiMode: "ACTIVE" } }
          : prev);
        router.refresh();
      }
    } finally {
      setConvActionLoading(false);
    }
  }

  // Transferência de conversa — agora aceita combinação livre de setor + atendente
  // (antes era um OU outro via toggle). Casos:
  //   só setor       → atribui setor + limpa atendente (qualquer um do setor pega)
  //   só atendente   → atribui atendente, mantém setor atual, força IN_PROGRESS
  //   setor + atend. → atribui ambos + força IN_PROGRESS (atend. é o responsável,
  //                    mas a conversa fica visível pra todo o setor)
  async function handleTransfer() {
    if (!selectedConv?.conversation?.id) return;
    const hasSetor     = !!transferSetorId;
    const hasAtendente = !!transferAssigneeId;
    if (!hasSetor && !hasAtendente) return;

    setTransferring(true);
    try {
      const body: Record<string, unknown> = {};
      if (hasSetor)     body.setorId    = transferSetorId;
      if (hasAtendente) {
        body.assigneeId = transferAssigneeId;
        body.status     = "IN_PROGRESS";
      } else if (hasSetor) {
        // Setor sem atendente: quem pegar do setor assume.
        body.assigneeId = null;
      }

      const res = await fetch(`/api/conversations/${selectedConv.conversation.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const data = await res.json();
        if (transferNote.trim()) {
          // Cria nota interna. Backend appenda no Lead.notes (legacy) pra
          // bolha aparecer na timeline; aqui replicamos local pra evitar
          // reload — pad de 0 nos minutos pra bater com formatBrazilDateTimeShort.
          await fetch(`/api/conversations/${selectedConv.conversation.id}/notes`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ body: transferNote.trim() }),
          }).catch(() => { /* não crítico */ });

          const now = new Date();
          const dd = String(now.getDate()).padStart(2, "0");
          const mm = String(now.getMonth() + 1).padStart(2, "0");
          const yy = String(now.getFullYear() % 100).padStart(2, "0");
          const hh = String(now.getHours()).padStart(2, "0");
          const mi = String(now.getMinutes()).padStart(2, "0");
          const author = userName || "Usuário";
          const newEntry = `[${dd}/${mm}/${yy} ${hh}:${mi}] ${transferNote.trim()} — ${author}`;
          setLeadNotes((prev) => prev ? `${newEntry}\n\n${prev}` : newEntry);
        }

        setSelectedConv({
          ...selectedConv,
          conversation: {
            ...selectedConv.conversation,
            setorId:    data.setorId,
            setor:      data.setor,
            assigneeId: data.assigneeId,
            assignee:   data.assignee,
            status:     hasAtendente ? "IN_PROGRESS" : selectedConv.conversation.status,
          },
        });
        setConvAssigneeOverride((prev) => {
          const m = new Map(prev);
          m.set(selectedConv.phone, data.assignee ?? null);
          return m;
        });
        if (hasAtendente) {
          setConvStatusOverride((prev) => {
            const m = new Map(prev);
            m.set(selectedConv.phone, "IN_PROGRESS");
            return m;
          });
        }

        setShowTransferModal(false);
        setTransferSetorId("");
        setTransferAssigneeId("");
        setTransferNote("");
        router.refresh();
      }
    } finally {
      setTransferring(false);
    }
  }

  async function handleNewConv(e: React.FormEvent) {
    e.preventDefault();
    let phone = newConvPhone.trim().replace(/\D/g, "");
    if (!phone || !newConvMsg.trim()) return;
    // Garante código do país Brasil (+55) se o número parece brasileiro sem DDI
    // Números brasileiros: DDD (2) + 8 ou 9 dígitos = 10 ou 11 dígitos no total
    if (!phone.startsWith("55") && (phone.length === 10 || phone.length === 11)) {
      phone = "55" + phone;
    }
    const instId = newConvInstanceId || instances.find((i) => i.status === "CONNECTED")?.id;
    if (!instId) { setNewConvError("Nenhuma instância conectada."); return; }
    setSendingNewConv(true);
    setNewConvError(null);
    const res = await fetch(`/api/whatsapp/${instId}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, text: newConvMsg.trim() }),
    });
    setSendingNewConv(false);
    if (!res.ok) {
      const d = await res.json();
      setNewConvError(d.error ?? "Erro ao enviar");
      return;
    }
    // Fechar o formulário e recarregar para a conversa aparecer
    setShowNewConv(false);
    setNewConvPhone("");
    setNewConvMsg("");
    setNewConvInstanceId("");
    router.refresh();
    // Após refresh, tentar abrir a nova conversa (pode demorar um ciclo)
    setTimeout(() => {
      const conv = conversations.find((c) => c.phone === phone || c.phone.endsWith(phone));
      if (conv) loadConversation(conv);
    }, 500);
  }

  // Carregar nomes de participantes ao abrir conversa de grupo
  async function loadParticipantContacts(phones: string[]) {
    if (!phones.length) return;
    // Also include country-code variant so DB lookups work regardless of storage format
    const phonesWithVariants = [...new Set(
      phones.flatMap((p) => {
        const digits = p.replace(/\D/g, "");
        const variants = [digits];
        if (digits.startsWith("55")) variants.push(digits.slice(2)); // sem 55
        else if (digits.length === 11) variants.push("55" + digits);  // com 55
        return variants;
      })
    )];
    const res = await fetch(`/api/whatsapp/participant-contact?phones=${phonesWithVariants.join(",")}`);
    if (!res.ok) return;
    const contacts: { phone: string; name: string | null; company: { id: string; name: string } | null }[] = await res.json();
    const names: Record<string, string> = {};
    const companies: Record<string, { id: string; name: string }> = {};
    for (const c of contacts) {
      const p = c.phone;
      // Store under both variants so resolveParticipant finds it
      const withoutCC = p.startsWith("55") && p.length > 11 ? p.slice(2) : p;
      const withCC = p.startsWith("55") ? p : "55" + p;
      if (c.name) { names[p] = c.name; names[withoutCC] = c.name; names[withCC] = c.name; }
      if (c.company) { companies[p] = c.company; companies[withoutCC] = c.company; }
    }
    // Merge instead of replace so switching conversations doesn't lose previous names
    setParticipantNames((prev) => ({ ...prev, ...names }));
    setParticipantCompanies((prev) => ({ ...prev, ...companies }));
  }

  async function handleOpenParticipantEdit(phone: string, originalJid?: string) {
    const norm = phone.replace("@s.whatsapp.net", "").replace(/\D/g, "");
    setEditingParticipant(norm);
    // Guarda o JID original (com @lid quando for o caso) pra opção de menção.
    setEditingParticipantJid(originalJid ?? phone);
    setParticipantMarkMode(null); // começa na tela de escolha
    setParticipantNameInput(participantNames[norm] ?? "");
    setParticipantCompanySearch("");
    setParticipantCompanyResults([]);
  }

  async function searchParticipantCompanies(q: string) {
    if (!q.trim()) return;
    const res = await fetch(`/api/companies?search=${encodeURIComponent(q)}`);
    if (res.ok) {
      const data = await res.json();
      setParticipantCompanyResults((data.companies ?? data).slice(0, 6));
    }
  }

  async function handleSaveParticipant(companyId?: string) {
    if (!editingParticipant) return;
    setSavingParticipant(true);
    const res = await fetch("/api/whatsapp/participant-contact", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: editingParticipant,
        name: participantNameInput.trim() || undefined,
        companyId,
      }),
    });
    setSavingParticipant(false);
    if (res.ok) {
      const { contact } = await res.json();
      setParticipantNames((prev) => ({ ...prev, [editingParticipant]: contact.name ?? prev[editingParticipant] }));
      if (contact.company) setParticipantCompanies((prev) => ({ ...prev, [editingParticipant]: contact.company }));
      setEditingParticipant(null);
    }
  }

  async function handleMarkAsMine(instanceId: string) {
    if (!editingParticipant) return;
    const inst = instances.find((i) => i.id === instanceId);
    if (!inst) return;
    setMarkingAsMine(true);
    const res = await fetch(`/api/whatsapp/${instanceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: editingParticipant }),
    });
    setMarkingAsMine(false);
    if (res.ok) {
      // Atualiza mapa local imediatamente — os balões do grupo mudam de lado sem precisar de router.refresh
      const norm = editingParticipant.replace(/^55/, "");
      setInstancePhoneOverrides((prev) => {
        const next = new Map(prev);
        next.set(editingParticipant, inst.instanceName);
        next.set(norm, inst.instanceName);
        return next;
      });
      setEditingParticipant(null);
      setParticipantMarkMode(null);
    }
  }

  // Marca o número como "da nossa equipe" (nosso, mas sem instância no LeadHub).
  // A partir daí, em qualquer grupo, as mensagens desse número aparecem como nossas.
  async function handleMarkAsTeam() {
    if (!editingParticipant) return;
    setMarkingAsTeam(true);
    const res = await fetch(`/api/whatsapp/team-numbers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: editingParticipant, companyId: selectedConv?.companyId }),
    });
    setMarkingAsTeam(false);
    if (res.ok) {
      const norm = editingParticipant.replace(/^55/, "");
      setTeamNumberOverrides((prev) => {
        const next = new Set(prev);
        next.add(editingParticipant);
        next.add(norm);
        return next;
      });
      setEditingParticipant(null);
      setParticipantMarkMode(null);
    }
  }

  async function searchGroupCompanies(q: string) {
    if (!q.trim()) return;
    setSearchingGroupCompany(true);
    const params = new URLSearchParams({ search: q });
    if (selectedConv?.companyId) params.set("companyId", selectedConv.companyId);
    const res = await fetch(`/api/companies?${params}`);
    if (res.ok) {
      const data = await res.json();
      setGroupCompanyResults((data.companies ?? data).slice(0, 8));
    }
    setSearchingGroupCompany(false);
  }

  async function handleAssignGroupCompany(targetCompanyId: string) {
    if (!selectedConv) return;
    setAssigningGroupCompany(true);
    setAssignGroupError(null);
    const res = await fetch("/api/whatsapp/group-company", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupJid: selectedConv.phone, targetCompanyId }),
    });
    setAssigningGroupCompany(false);
    if (res.ok) {
      const { contact } = await res.json();
      setSelectedConv({ ...selectedConv, companyContact: { id: contact.id, name: contact.name, role: "CONTACT", hasAccess: false, company: contact.company } });
      setShowGroupCompany(false);
      setGroupCompanySearch("");
      setGroupCompanyResults([]);
      router.refresh();
    } else {
      const err = await res.json().catch(() => ({}));
      setAssignGroupError(err.error ?? "Erro ao atribuir empresa");
    }
  }

  async function handleCreateAndAssignCompany(name: string) {
    if (!selectedConv || !name.trim()) return;
    setCreatingGroupCompany(true);
    setAssignGroupError(null);
    // 1. Criar a empresa
    const createRes = await fetch("/api/companies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    if (!createRes.ok) {
      const err = await createRes.json().catch(() => ({}));
      setAssignGroupError(err.error ?? "Erro ao criar empresa");
      setCreatingGroupCompany(false);
      return;
    }
    const newCompany = await createRes.json();
    // 2. Atribuir o grupo à nova empresa
    await handleAssignGroupCompany(newCompany.id);
    setCreatingGroupCompany(false);
  }

  // Criar empresa e avançar direto para o passo 2 do formulário de contato individual
  async function handleCreateCompanyForContact(name: string) {
    if (!name.trim()) return;
    setCreatingContactCompany(true);
    const createRes = await fetch("/api/companies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    if (!createRes.ok) {
      const err = await createRes.json().catch(() => ({}));
      alert(err.error ?? "Erro ao criar empresa");
      setCreatingContactCompany(false);
      return;
    }
    const newCompany = await createRes.json();
    // Avança para o passo 2 com a empresa recém-criada
    setAddContactForm((prev) => ({ ...prev, companyId: newCompany.id, companyName: newCompany.name }));
    setCompanySearch("");
    setCompanyResults([]);
    setCreatingContactCompany(false);
  }

  async function handleSaveName(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedConv || !leadName.trim()) return;
    setSavingName(true);

    if (selectedConv.lead) {
      // Lead já existe: só atualiza o nome
      await fetch(`/api/leads/${selectedConv.lead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: leadName.trim() }),
      });
      setSelectedConv({ ...selectedConv, lead: { ...selectedConv.lead, name: leadName.trim() } });
    } else {
      // Sem lead: cria um contato na caixa de entrada (pipeline: null)
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: selectedConv.phone,
          name: leadName.trim(),
          pipeline: null,
          source: "whatsapp",
          companyId: selectedConv.companyId,
        }),
      });
      if (res.ok) {
        const newLead = await res.json();
        // Vincula as mensagens desse telefone ao novo lead
        await fetch("/api/whatsapp/link-prospect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: selectedConv.phone, companyId: selectedConv.companyId, leadId: newLead.id }),
        });
        setSelectedConv({
          ...selectedConv,
          lead: {
            id: newLead.id, name: newLead.name, status: newLead.status,
            notes: null, pipeline: null, pipelineStage: null,
            attendanceStatus: null, expectedReturnAt: null,
          },
        });
      }
    }

    setSavingName(false);
    setEditingName(false);
    router.refresh();
  }

  // Guarda da última chamada de loadConversation. Cliques rápidos entre A e B
  // disparam fetches paralelos; se a resposta de A chega depois de B, ela
  // sobrescrevia as mensagens de B (timeline da pessoa errada). Cada chamada
  // recebe um token incrementado e só aplica os resultados se ainda for o
  // último (loadTokenRef.current === myToken).
  const loadTokenRef = useRef(0);

  async function loadConversation(conv: Conversation) {
    const myToken = ++loadTokenRef.current;
    setSelectedConv(conv);
    setShowConvertForm(false);
    setShowTicketForm(false);
    setShowOportunidadeForm(false);
    setTicketCreated(false);
    setShowLinkProspect(false);
    setConvMessages([]);
    // O texto começa vazio — a assinatura agora é anexada no envio se o toggle estiver ligado
    setReplyText("");
    setPendingMentions([]);
    setReplyError(null);
    setEditingName(false);
    setLeadName(conv.lead?.name ?? "");
    setLeadNotes(conv.lead?.notes ?? "");
    setShowNotesPanel(false);
    setNewNote("");
    setAttendanceStatus(conv.lead?.attendanceStatus ?? null);
    setExpectedReturn(conv.lead?.expectedReturnAt ? new Date(conv.lead.expectedReturnAt).toISOString().slice(0, 16) : "");
    setShowAddCompany(false);
    setCompanySearch(""); setCompanyResults([]);
    setAddContactForm({ companyId: "", companyName: "", contactName: "", role: "CONTACT" });
    setShowMergePanel(false);
    setMergeSearch(""); setMergeResults([]);
    setOpenTicket(null);
    setShowActionsMenu(false);
    setShowAiPanel(false);
    setAiSummary(null);
    setAiIntent(null);
    setAiSuggestedReply(null);
    setLoadingMsgs(true);

    // Marca a conversa como lida (zera unreadCount no backend)
    if (conv.conversation?.id && conv.conversation.unreadCount > 0) {
      fetch(`/api/conversations/${conv.conversation.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "markRead" }),
      }).catch(() => { /* não crítico */ });
    }

    const params = new URLSearchParams({
      phone: conv.phone,
      limit: String(MESSAGES_PAGE_SIZE),
    });
    if (conv.companyId) params.set("companyId", conv.companyId);

    const ticketParams = new URLSearchParams({ phone: conv.phone, openOnly: "true" });
    if (conv.companyId) ticketParams.set("companyId", conv.companyId);

    const [msgsRes, campaignsRes, ticketsRes] = await Promise.all([
      fetch(`/api/whatsapp/messages?${params}`),
      fetch(`/api/campaigns?companyId=${conv.companyId}`),
      fetch(`/api/tickets?${ticketParams}`),
    ]);

    // Se o usuário já clicou em outra conversa enquanto esses fetches rodavam,
    // descarta tudo — não aplica em estado que pertence a outra conversa.
    if (loadTokenRef.current !== myToken) return;

    const msgsData = await msgsRes.json();
    // Resposta paginada = { messages, hasMore }; resposta legacy = array puro.
    const msgs: WaMessage[] = Array.isArray(msgsData) ? msgsData : (msgsData.messages ?? []);
    const more = Array.isArray(msgsData) ? false : Boolean(msgsData.hasMore);
    if (loadTokenRef.current !== myToken) return;
    setHasMoreMessages(more);
    // Set forceScroll BEFORE updating convMessages so the useEffect sees it as true
    forceScrollRef.current = true;
    setConvMessages(msgs);

    // Para grupos: carregar nomes dos participantes
    if (conv.phone.includes("@g.us")) {
      // Normalize phones to "without country code" format (same as saved in CompanyContact.phone)
      const participantPhones = [...new Set(
        msgs.filter((m: any) => m.participantPhone).map((m: any) => {
          const raw = (m.participantPhone as string).replace("@s.whatsapp.net", "").replace(/\D/g, "");
          return raw.startsWith("55") && raw.length > 11 ? raw.slice(2) : raw;
        })
      )] as string[];
      loadParticipantContacts(participantPhones);
    }

    if (campaignsRes.ok) {
      const data = await campaignsRes.json();
      if (loadTokenRef.current === myToken) setCampaigns(data.campaigns ?? data);
    }
    if (ticketsRes.ok) {
      const tickets = await ticketsRes.json();
      if (loadTokenRef.current === myToken) setOpenTicket(tickets[0] ?? null);
    }
    if (loadTokenRef.current === myToken) setLoadingMsgs(false);
  }

  async function handleConvertLead(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedConv) return;
    setConverting(true);
    const res = await fetch("/api/whatsapp/convert-lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: selectedConv.phone,
        companyId: selectedConv.companyId,
        name: convertForm.name || null,
        status: convertForm.status,
        campaignId: convertForm.campaignId || null,
      }),
    });
    const data = await res.json();
    setConverting(false);
    setShowConvertForm(false);
    if (data.lead) {
      setSelectedConv({ ...selectedConv, lead: { ...data.lead, notes: null } });
      router.refresh();
    }
  }

  // Move o lead da conversa para outra etapa do pipeline. Usado pela barra de
  // ações (inclusive no modo Visão, onde não há menu + Ações). Mantém o
  // pipeline atual do lead; se ele não tinha pipeline, assume LEADS.
  const [movingStage, setMovingStage] = useState(false);
  async function handleMoveLeadStage(stageName: string) {
    if (!selectedConv?.lead?.id || !stageName) return;
    const targetPipeline = selectedConv.lead.pipeline ?? "LEADS";
    setMovingStage(true);
    try {
      const res = await fetch(`/api/leads/${selectedConv.lead.id}`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ pipeline: targetPipeline, pipelineStage: stageName }),
      });
      if (res.ok) {
        setSelectedConv((prev) => prev?.lead
          ? { ...prev, lead: { ...prev.lead, pipeline: targetPipeline, pipelineStage: stageName } }
          : prev);
        router.refresh();
      }
    } finally {
      setMovingStage(false);
    }
  }

  // Pede pra IA ler a conversa e sugerir assunto/descrição. Não envia nada:
  // preenche os campos pro atendente revisar e ajustar antes de abrir.
  async function handleSuggestTicket() {
    if (!selectedConv) return;
    setSuggestingTicket(true);
    setSuggestError(null);
    try {
      const params = new URLSearchParams({ phone: selectedConv.phone });
      if (selectedConv.companyId) params.set("companyId", selectedConv.companyId);
      const res = await fetch(`/api/ai/ticket-draft?${params}`);
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSuggestError(d.error ?? "Não consegui gerar a sugestão.");
        return;
      }
      setTicketForm((prev) => ({
        title: d.title || prev.title,
        description: d.description || prev.description,
      }));
    } catch {
      setSuggestError("Falha de conexão ao falar com a IA.");
    } finally {
      setSuggestingTicket(false);
    }
  }

  const ticketClientId = selectedConv?.companyContact?.company?.id ?? null;
  useEffect(() => {
    if (!showTicketForm) return;
    setTicketProjetoId("");
    setTicketEtapaId("");
    setTicketProjetos([]);
    if (!ticketClientId) return;
    let cancelled = false;
    setLoadingTicketProjetos(true);
    fetch(`/api/projetos?clientCompanyId=${encodeURIComponent(ticketClientId)}`)
      .then((r) => (r.ok ? r.json() : { projects: [] }))
      .then((d) => {
        if (cancelled) return;
        const list = Array.isArray(d.projects) ? d.projects : [];
        setTicketProjetos(list);
        if (list.length === 1) pickTicketProjeto(list[0].id, list);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingTicketProjetos(false); });
    return () => { cancelled = true; };
  }, [showTicketForm, ticketClientId]);

  async function handleCreateTicket(e?: React.FormEvent) {
    e?.preventDefault();
    if (!selectedConv) return;
    setConvertingTicket(true);
    setTicketError(null);
    // dueDate default: amanhã 17h (igual ao /chamados/novo)
    const due = new Date();
    due.setDate(due.getDate() + 1);
    due.setHours(17, 0, 0, 0);
    const res = await fetch("/api/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: ticketForm.title || `Suporte — ${selectedConv.lead?.name ?? selectedConv.phone}`,
        description: ticketForm.description || `Contato via WhatsApp: ${selectedConv.phone}`,
        companyId: selectedConv.companyId,
        priority: "MEDIUM",
        phone: selectedConv.phone,
        dueDate: due.toISOString(),
        // Cliente da conversa (contato 1:1 ou empresa atribuída ao grupo) já
        // vinculado, e quem está abrindo entra como responsável — antes o
        // chamado nascia sem cliente e sem ninguém.
        ...(selectedConv.companyContact?.company?.id
          ? { clientCompanyId: selectedConv.companyContact.company.id }
          : {}),
        ...(currentUserId ? { assigneeId: currentUserId } : {}),
        ...(ticketProjetoId ? { projetoId: ticketProjetoId } : {}),
        ...(ticketProjetoId && ticketEtapaId ? { etapaId: ticketEtapaId } : {}),
        // Cliente acompanha → gera link público (sem login)
        sharePublic: ticketShare,
      }),
    });
    setConvertingTicket(false);
    if (res.ok) {
      const newTicket = await res.json();
      setOpenTicket({ id: newTicket.id, title: newTicket.title, status: newTicket.status });
      setTicketCreated(true);
      setShowTicketForm(false);
      // Avisa o cliente na própria conversa (mesma instância do atendimento).
      // Vai pelo endpoint normal de envio: entra no histórico e respeita guards.
      if (ticketNotify && currentSendInstance) {
        const link = newTicket.publicToken
          ? `${window.location.origin}/acompanhar/${newTicket.publicToken}`
          : null;
        const aviso =
          `🎫 Abrimos um chamado pra você: *${newTicket.title}*\n\n` +
          (link
            ? `Acompanhe o andamento por aqui:\n${link}`
            : `Nossa equipe já está com ele e vai te atualizar por aqui.`);
        const r = await fetch(`/api/whatsapp/${currentSendInstance.id}/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: selectedConv.phone, text: aviso }),
        });
        if (r.ok) {
          const d = await r.json().catch(() => ({}));
          if (d.message) setConvMessages((prev) => [...prev, d.message]);
          forceScrollRef.current = true;
        } else {
          const d = await r.json().catch(() => ({}));
          setTicketError(`Chamado criado, mas não consegui avisar o cliente: ${d.error ?? "erro no envio"}`);
        }
      }
      router.refresh();
    } else {
      const data = await res.json().catch(() => ({}));
      setTicketError(data?.error ?? "Não foi possível criar o chamado");
    }
  }

  async function handleCreateOportunidade(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedConv) return;
    setConvertingOportunidade(true);
    const res = await fetch("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: selectedConv.phone,
        name: oportunidadeForm.name.trim() || selectedConv.lead?.name || null,
        value: oportunidadeForm.value ? parseFloat(oportunidadeForm.value.replace(",", ".")) : null,
        pipeline: "OPORTUNIDADES",
        source: "whatsapp",
        companyId: selectedConv.companyId,
      }),
    });
    setConvertingOportunidade(false);
    if (res.ok) {
      const newLead = await res.json();
      setSelectedConv({ ...selectedConv, lead: { ...newLead, notes: null } });
      setShowOportunidadeForm(false);
      setOportunidadeForm({ name: "", value: "" });
      router.refresh();
    }
  }

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!newNote.trim()) return;
    const convId = selectedConv?.conversation?.id;
    if (!convId) return;
    setSavingNote(true);
    const now = new Date();
    const dateStr =
      now.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }) +
      " " +
      now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    const author = userName || "Usuário";
    const entry = `[${dateStr}] ${newNote.trim()} — ${author}`;
    const combined = leadNotes ? `${entry}\n\n${leadNotes}` : entry;

    // Salva via /api/conversations/:id/notes — funciona pra grupos sem Lead
    // (escreve em ConversationNote) e também appenda em Lead.notes no backend
    // quando há lead, mantendo compatibilidade com a timeline antiga.
    await fetch(`/api/conversations/${convId}/notes`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ body: newNote.trim() }),
    }).catch(() => { /* não crítico — UI já tem update otimista */ });

    setLeadNotes(combined);
    setNewNote("");
    setSavingNote(false);
    setShowNotesPanel(true); // keep open to see the new note
    router.refresh();
  }

  // Comprime imagem client-side antes de enviar: canvas → JPEG 1920px max, 0.85.
  // Reduz prints de 3-4MB pra ~150-400KB, sem perda visível.
  async function compressImageFile(file: File): Promise<{ base64: string; mimeType: string; previewUrl: string; sizeKB: number }> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const MAX_DIM = 1920;
          const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Canvas indisponível");
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
          const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, "");
          const sizeKB = Math.round((base64.length * 3) / 4 / 1024);
          URL.revokeObjectURL(url);
          resolve({ base64, mimeType: "image/jpeg", previewUrl: dataUrl, sizeKB });
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Não foi possível ler a imagem."));
      };
      img.src = url;
    });
  }

  async function handlePickMedia(file: File | null) {
    setMediaError(null);
    if (!file) return;

    // Documento (PDF, planilha, zip...). Vai inteiro, sem compressão — e o
    // base64 trafega pelo Next, por isso o teto baixo: 10MB de arquivo já
    // viram ~13,5MB de JSON. Acima disso o caminho certo é o MinIO, não
    // engrossar a requisição.
    if (!file.type.startsWith("image/")) {
      if (file.type.startsWith("video/")) {
        setMediaError("Vídeo ainda não — por enquanto imagem e documento (PDF, planilha, zip).");
        return;
      }
      if (file.size > DOC_MAX_BYTES) {
        setMediaError(`Arquivo muito grande (${formatFileSize(file.size)}). O limite é ${formatFileSize(DOC_MAX_BYTES)}.`);
        return;
      }
      try {
        const base64 = await fileToBase64(file);
        setPendingMedia({
          base64,
          mimeType: file.type || "application/octet-stream",
          previewUrl: "",
          sizeKB: Math.round(file.size / 1024),
          sizeBytes: file.size,
          kind: "document",
          fileName: file.name,
        });
      } catch (err: any) {
        setMediaError(err?.message ?? "Falha ao ler o arquivo.");
      }
      return;
    }

    // Limite generoso pré-compressão (40MB): protege contra arrastar vídeo por engano.
    if (file.size > 40 * 1024 * 1024) {
      setMediaError("Imagem muito grande (>40MB).");
      return;
    }
    try {
      const result = await compressImageFile(file);
      setPendingMedia({ ...result, kind: "image" });
    } catch (err: any) {
      setMediaError(err?.message ?? "Falha ao processar imagem.");
    }
  }

  async function handleReply(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedConv) return;
    if (!pendingMedia && !replyText.trim()) return;

    // Usa exatamente a instância resolvida pelo useMemo currentSendInstance
    // (mesma lógica do preview): em 1:1 trava na que o cliente contatou;
    // em grupo respeita override/última usada. Garante que o que aparece
    // "Escreva via X" é o que realmente envia.
    const inst = currentSendInstance;

    if (!inst) {
      setReplyError("Nenhuma instância conectada. Configure em Configurações → Instâncias WhatsApp.");
      return;
    }

    setSendingReply(true);
    setReplyError(null);

    // Se o usuário ativou a assinatura, anexa "-- _{nome}_" ao final da mensagem.
    // Underscores rendem itálico no WhatsApp. Em envio de imagem sem caption,
    // não força assinatura sozinha (ficaria estranho mandar imagem com só "-- _x_").
    const trimmedText = replyText.trim();
    const finalText = trimmedText && (includeSignature && userSignature)
      ? `${trimmedText}\n\n-- _${userSignature}_`
      : trimmedText;

    const payload: Record<string, unknown> = { phone: selectedConv.phone, text: finalText };
    if (pendingMedia) {
      payload.media = pendingMedia.base64;
      payload.mediaMimeType = pendingMedia.mimeType;
      payload.mediaType = pendingMedia.kind === "document" ? "document" : "image";
      if (pendingMedia.kind === "document") payload.fileName = pendingMedia.fileName;
    }
    if (replyingTo?.externalId) {
      payload.quotedExternalId = replyingTo.externalId;
      payload.quotedBody = replyingTo.body;
      payload.quotedFromMe = replyingTo.direction === "OUTBOUND";
    }
    // Menções: só inclui os que ainda têm o token @<numero> no texto final
    // (usuário pode ter apagado). Manda os JIDs (com @lid quando for o caso).
    if (pendingMentions.length > 0) {
      const active = pendingMentions.filter((m) => finalText.includes(`@${m.token}`));
      if (active.length > 0) payload.mentioned = active.map((m) => m.jid);
    }

    const res = await fetch(`/api/whatsapp/${inst.id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    setSendingReply(false);

    if (!res.ok) {
      const data = await res.json();
      setReplyError(data.error ?? "Erro ao enviar mensagem");
    } else {
      const data = await res.json();
      forceScrollRef.current = true; // sempre vai ao fundo ao enviar mensagem
      setConvMessages((prev) => [
        ...prev,
        data.message ?? {
          id: `tmp-${Date.now()}`,
          body: finalText || (pendingMedia ? (pendingMedia.kind === "document" ? "[documento]" : "[imagem]") : ""),
          direction: "OUTBOUND",
          receivedAt: new Date().toISOString(),
          participantPhone: null,
          participantName: null,
          instance: { instanceName: inst.instanceName },
          campaign: null,
          ack: 0,
          quotedId: replyingTo?.externalId ?? null,
          quotedBody: replyingTo?.body ?? null,
          hasMedia: !!pendingMedia,
          mediaType: pendingMedia?.mimeType ?? null,
          fileName: pendingMedia?.fileName ?? null,
          fileSize: pendingMedia?.sizeBytes ?? (pendingMedia ? pendingMedia.sizeKB * 1024 : null),
        },
      ]);
      // Retorno cumprido: a conversa estava "Aguardando retorno" e nós retornamos.
      // Reflete na hora — sai do roxo (SCHEDULED) e some do calendário/agendados.
      if (data.returnFulfilled) {
        setConvStatusOverride((prev) => new Map(prev).set(selectedConv.phone, "WAITING_CUSTOMER"));
        setSelectedConv((prev) => prev && prev.lead
          ? { ...prev, lead: { ...prev.lead, expectedReturnAt: null, attendanceStatus: "IN_PROGRESS" } }
          : prev);
      }
      // Após enviar, limpa citação, textarea, menções e anexo de mídia
      setReplyingTo(null);
      setReplyText("");
      setPendingMentions([]);
      setPendingMedia(null);
      setMediaError(null);
      if (mediaInputRef.current) mediaInputRef.current.value = "";
      // Mantém o foco no campo de texto pra digitar a próxima sem reclicar.
      // setTimeout pra rodar depois do re-render que reabilita a textarea
      // (disabled={sendingReply} a desabilita durante o envio e blura).
      setTimeout(() => {
        const ta = replyTextareaRef.current;
        if (ta) { ta.style.height = "auto"; ta.focus(); }
      }, 0);
    }
  }

  // Envia um áudio gravado no compositor como mensagem de VOZ (PTT).
  // Isolado do handleReply: áudio não leva texto/assinatura/menções.
  // Retorna true em sucesso (o gravador limpa a prévia).
  async function handleSendAudio(base64: string, mimeType: string): Promise<boolean> {
    if (!selectedConv) return false;
    const inst = currentSendInstance;
    if (!inst) {
      setReplyError("Nenhuma instância conectada. Configure em Configurações → Instâncias WhatsApp.");
      return false;
    }
    setReplyError(null);
    const payload: Record<string, unknown> = {
      phone: selectedConv.phone,
      text: "",
      media: base64,
      mediaMimeType: mimeType,
      mediaType: "audio",
    };
    if (replyingTo?.externalId) {
      payload.quotedExternalId = replyingTo.externalId;
      payload.quotedBody = replyingTo.body;
      payload.quotedFromMe = replyingTo.direction === "OUTBOUND";
    }
    const res = await fetch(`/api/whatsapp/${inst.id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setReplyError(data.error ?? "Erro ao enviar áudio");
      return false;
    }
    forceScrollRef.current = true;
    if (data.message) setConvMessages((prev) => [...prev, data.message]);
    if (data.returnFulfilled) {
      setConvStatusOverride((prev) => new Map(prev).set(selectedConv.phone, "WAITING_CUSTOMER"));
    }
    setReplyingTo(null);
    return true;
  }

  async function searchProspects(q: string) {
    if (!q.trim() || !selectedConv) return;
    setSearchingProspect(true);
    const params = new URLSearchParams({
      pipeline: "PROSPECCAO",
      search: q.trim(),
      companyId: selectedConv.companyId,
      limit: "8",
    });
    const res = await fetch(`/api/leads?${params}`);
    if (res.ok) {
      const data = await res.json();
      setProspectResults(data.leads ?? []);
    }
    setSearchingProspect(false);
  }

  async function handleLinkProspect(prospectId: string) {
    if (!selectedConv) return;
    setLinkingProspect(true);
    // Atualiza o prospect: adiciona o telefone da conversa e vincula as mensagens
    await fetch(`/api/leads/${prospectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: selectedConv.phone }),
    });
    // Vincula as mensagens desse telefone ao prospect
    await fetch("/api/whatsapp/link-prospect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: selectedConv.phone,
        companyId: selectedConv.companyId,
        leadId: prospectId,
      }),
    });
    setLinkingProspect(false);
    setShowLinkProspect(false);
    setProspectSearch("");
    setProspectResults([]);
    router.refresh();
  }

  async function searchCompanies(q: string) {
    setSearchingCompany(true);
    const res = await fetch(`/api/companies?search=${encodeURIComponent(q)}`);
    if (res.ok) setCompanyResults(await res.json());
    setSearchingCompany(false);
  }

  async function handleAddAsContact() {
    if (!selectedConv || !addContactForm.companyId) return;
    setSavingContact(true);
    // O endpoint cadastra o número no cliente escolhido e tira de qualquer
    // outro cliente da agência — as próximas mensagens já caem certo.
    const ok = await linkSelectedConvToClient(addContactForm.companyId, {
      name: addContactForm.contactName || selectedConv.lead?.name || null,
      role: addContactForm.role,
    });
    if (ok) {
      setShowAddCompany(false);
      setAddContactForm({ companyId: "", companyName: "", contactName: "", role: "CONTACT" });
      setCompanyResults([]);
      setCompanySearch("");
    }
    setSavingContact(false);
  }

  async function quickResolve(e: React.MouseEvent, conv: Conversation) {
    e.stopPropagation();
    // Override otimista — chip da lista vira CLOSED imediatamente
    setConvStatusOverride((prev) => new Map(prev).set(conv.phone, "CLOSED"));
    setLocalAttendanceOverrides((prev) => new Map(prev).set(conv.phone, "RESOLVED"));

    // Caminho preferido: usar a Conversation API direto (a sincronização para Lead.attendanceStatus
    // acontece no backend via mapConvStatusToLegacy)
    if (conv.conversation?.id) {
      const res = await fetch(`/api/conversations/${conv.conversation.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "close" }),
      });
      if (res.ok && selectedConv?.phone === conv.phone) {
        setSelectedConv((prev) => prev ? {
          ...prev,
          conversation: prev.conversation ? { ...prev.conversation, status: "CLOSED" } : prev.conversation,
          lead: prev.lead ? { ...prev.lead, attendanceStatus: "RESOLVED" } : prev.lead,
        } : prev);
        setAttendanceStatus("RESOLVED");
      }
      router.refresh();
      return;
    }

    // Fallback (sem Conversation): fluxo legacy via Lead.attendanceStatus
    if (!conv.lead) {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: conv.phone, pipeline: null, source: "whatsapp", companyId: conv.companyId }),
      });
      if (res.ok) {
        const newLead = await res.json();
        await fetch(`/api/leads/${newLead.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ attendanceStatus: "RESOLVED" }),
        });
        if (selectedConv?.phone === conv.phone) {
          setAttendanceStatus("RESOLVED");
          setSelectedConv({ ...selectedConv!, lead: { id: newLead.id, name: newLead.name, status: newLead.status, notes: null, pipeline: null, pipelineStage: null, attendanceStatus: "RESOLVED", expectedReturnAt: null } });
        }
      }
      router.refresh();
      return;
    }
    await fetch(`/api/leads/${conv.lead.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attendanceStatus: "RESOLVED" }),
    });
    if (selectedConv?.phone === conv.phone) {
      setAttendanceStatus("RESOLVED");
      setSelectedConv({ ...selectedConv, lead: { ...selectedConv.lead!, attendanceStatus: "RESOLVED" } });
    }
    router.refresh();
  }

  function searchMergeTargets(q: string) {
    const lower = q.toLowerCase();
    const results = conversations
      .filter((c) => c.phone !== selectedConv?.phone)
      .filter((c) =>
        c.phone.includes(q) ||
        c.lead?.name?.toLowerCase().includes(lower) ||
        c.companyContact?.name?.toLowerCase().includes(lower)
      )
      .slice(0, 8)
      .map((c) => ({ phone: c.phone, name: c.companyContact?.name ?? c.lead?.name ?? null }));
    setMergeResults(results);
  }

  async function handleMerge(mergePhone: string) {
    if (!selectedConv) return;
    setMergingContacts(true);
    const res = await fetch("/api/whatsapp/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        keepPhone: selectedConv.phone,
        mergePhone,
        companyId: selectedConv.companyId,
      }),
    });
    setMergingContacts(false);
    if (res.ok) {
      setShowMergePanel(false);
      setMergeSearch(""); setMergeResults([]);
      router.refresh();
    } else {
      const data = await res.json();
      alert(data.error ?? "Erro ao mesclar contatos");
    }
  }

  async function handleAiSummarize() {
    if (!selectedConv) return;
    setAiLoadingSummary(true);
    setAiSummary(null);
    setAiIntent(null);
    const params = new URLSearchParams({ phone: selectedConv.phone, companyId: selectedConv.companyId });
    try {
      const res = await fetch(`/api/ai/summarize?${params}`);
      if (res.ok) {
        const data = await res.json();
        setAiSummary(data.summary ?? null);
        setAiIntent(data.intent ?? null);
      } else {
        const err = await res.json().catch(() => ({}));
        setAiSummary(err.error ?? "Erro ao gerar resumo. Verifique se a API Key da OpenAI está configurada.");
      }
    } catch {
      setAiSummary("Falha de conexão ao chamar a IA.");
    }
    setAiLoadingSummary(false);
  }

  async function handleAiSuggestReply() {
    if (!selectedConv) return;
    setAiLoadingReply(true);
    setAiSuggestedReply(null);
    const params = new URLSearchParams({ phone: selectedConv.phone, companyId: selectedConv.companyId });
    try {
      const res = await fetch(`/api/ai/suggest-reply?${params}`);
      if (res.ok) {
        const data = await res.json();
        setAiSuggestedReply(data.reply ?? null);
      } else {
        const err = await res.json().catch(() => ({}));
        setAiSuggestedReply(err.error ?? "Erro ao gerar sugestão.");
      }
    } catch {
      setAiSuggestedReply("Falha de conexão ao chamar a IA.");
    }
    setAiLoadingReply(false);
  }

  async function handleAiQualify() {
    if (!selectedConv) return;
    setAiLoadingQualify(true);
    setAiQualify(null);
    setAiQualifyError(null);
    const params = new URLSearchParams({ phone: selectedConv.phone, companyId: selectedConv.companyId });
    try {
      const res = await fetch(`/api/ai/qualify?${params}`, { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        setAiQualify({ data: data.data, leadUpdated: data.leadUpdated, hasLead: data.hasLead });
        if (data.leadUpdated) router.refresh();
      } else {
        const err = await res.json().catch(() => ({}));
        setAiQualifyError(err.error ?? "Erro ao qualificar.");
      }
    } catch {
      setAiQualifyError("Falha de conexão ao chamar a IA.");
    }
    setAiLoadingQualify(false);
  }

  async function handleSetAttendance(status: string) {
    if (!selectedConv) return;
    setSavingAttendance(true);
    setAttendanceStatus(status);
    // Atualiza sidebar imediatamente (antes do router.refresh() chegar)
    setLocalAttendanceOverrides(prev => new Map(prev).set(selectedConv.phone, status));

    if (!selectedConv.lead) {
      // Sem lead: criar registro mínimo para rastrear atendimento
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: selectedConv.phone, pipeline: null, source: "whatsapp", companyId: selectedConv.companyId }),
      });
      if (res.ok) {
        const newLead = await res.json();
        const patchBody: any = { attendanceStatus: status };
        if (status === "SCHEDULED" && expectedReturn) patchBody.expectedReturnAt = new Date(expectedReturn).toISOString();
        const patchRes = await fetch(`/api/leads/${newLead.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patchBody),
        });
        // Pega o lead atualizado (com a nota appended quando agendou)
        let patchedNotes: string | null = null;
        if (patchRes.ok) {
          try {
            const patched = await patchRes.json();
            if (typeof patched?.notes === "string") patchedNotes = patched.notes;
          } catch { /* não crítico */ }
        }
        setSelectedConv({ ...selectedConv, lead: { id: newLead.id, name: newLead.name, status: newLead.status, notes: patchedNotes, pipeline: null, pipelineStage: null, attendanceStatus: status, expectedReturnAt: status === "SCHEDULED" && expectedReturn ? expectedReturn : null } });
        if (status === "SCHEDULED" && patchedNotes) {
          setLeadNotes(patchedNotes);
        }
      }
      setSavingAttendance(false);
      router.refresh();
      return;
    }

    const body: any = { attendanceStatus: status };
    if (status === "SCHEDULED" && expectedReturn) {
      body.expectedReturnAt = new Date(expectedReturn).toISOString();
    } else if (status !== "SCHEDULED") {
      body.expectedReturnAt = null;
    }
    const patchRes = await fetch(`/api/leads/${selectedConv.lead.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!patchRes.ok) {
      // Reverte o otimista — sem isso, UI mostra status novo mas backend
      // rejeitou (ex: 403 sem canViewLeads). Antes o usuário "agendava" e
      // nada persistia, sem feedback nenhum.
      let errMsg = "Erro ao salvar agendamento";
      try { const err = await patchRes.json(); errMsg = err.error ?? errMsg; } catch { /* ignore */ }
      alert(errMsg);
      setAttendanceStatus(selectedConv.lead.attendanceStatus ?? null);
      setLocalAttendanceOverrides(prev => { const next = new Map(prev); next.delete(selectedConv.phone); return next; });
      setSavingAttendance(false);
      return;
    }

    // Quando agenda retorno, o backend appenda uma nota visual ao Lead.notes.
    // Atualizamos leadNotes local pra a bolha roxa aparecer no chat sem
    // precisar recarregar a página inteira.
    if (patchRes.ok && status === "SCHEDULED") {
      try {
        const updatedLead = await patchRes.json();
        if (typeof updatedLead?.notes === "string") {
          setLeadNotes(updatedLead.notes);
        }
      } catch { /* não crítico */ }
    }

    // Atualização otimista do chip novo: traduz attendanceStatus para ConvStatus
    // Sem isso o chip do header continua mostrando o status anterior até o
    // router.refresh() ir e voltar.
    const convStatusFromLegacy: Record<string, ConvStatus> = {
      WAITING: "OPEN", IN_PROGRESS: "IN_PROGRESS", SCHEDULED: "SCHEDULED", RESOLVED: "CLOSED",
    };
    const newConvStatus = convStatusFromLegacy[status];
    if (newConvStatus) {
      setConvStatusOverride(prev => new Map(prev).set(selectedConv.phone, newConvStatus));
      if (selectedConv.conversation) {
        setSelectedConv({
          ...selectedConv,
          conversation: { ...selectedConv.conversation, status: newConvStatus },
        });
      }
    }

    setSavingAttendance(false);
    router.refresh();
  }

  function formatTime(dt: string) {
    const d = new Date(dt);
    const now = new Date();
    const today     = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today.getTime() - 86_400_000);
    const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    const dayStart  = new Date(d.getFullYear(), d.getMonth(), d.getDate());

    if (dayStart >= today)     return time;
    if (dayStart >= yesterday) return `ontem ${time}`;
    const daysAgo = Math.round((today.getTime() - dayStart.getTime()) / 86_400_000);
    if (daysAgo < 7) {
      const weekday = d.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
      return `${weekday} ${time}`;
    }
    return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) + " " + time;
  }

  function formatDateDivider(dt: string) {
    const d = new Date(dt);
    const now = new Date();
    const today     = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today.getTime() - 86_400_000);
    const dayStart  = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    if (dayStart >= today)     return "Hoje";
    if (dayStart >= yesterday) return "Ontem";
    return d.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" });
  }

  // Anel de urgência no avatar — cor por status da Conversation + tempo sem resposta.
  // Para OPEN, retorna `meter` (progresso 0-1) que é renderizado como termômetro
  // circular SVG (vai enchendo cyan→amarelo→laranja→vermelho conforme passa o tempo).
  // Para os demais status, usa anel estático grosso (ring-4).
  type UrgencyRing = {
    ring: string;
    Icon: LucideIcon | null;
    iconColor: string;
    pulse: boolean;
    meter?: { progress: number; color: string }; // 0-1+ — só para OPEN
  };
  // Status de EXIBIÇÃO: se a última mensagem é NOSSA (OUTBOUND), não há cliente
  // esperando por nós — uma conversa OPEN/PENDING (vermelho) já foi respondida,
  // então mostra "Aguardando cliente". Corrige grupos onde o eco da própria
  // mensagem reabria o status. (O status cru continua no banco; isto é só UI.)
  const displayConvStatus = useCallback((conv: Conversation): ConvStatus | undefined => {
    const raw = (convStatusOverride.get(conv.phone) ?? conv.conversation?.status) as ConvStatus | undefined;
    if ((raw === "PENDING" || raw === "OPEN") && conv.lastMsg?.direction === "OUTBOUND") return "WAITING_CUSTOMER";
    return raw;
  }, [convStatusOverride]);

  function getUrgencyRing(conv: Conversation): UrgencyRing {
    const isInbound = conv.lastMsg?.direction === "INBOUND";
    const pipeline  = conv.lead?.pipeline;

    // Status da Conversation é a fonte da verdade (com override local + regra de exibição)
    const convStatus: ConvStatus | undefined = displayConvStatus(conv);

    if (convStatus === "PENDING")          return { ring: "ring-4 ring-red-500",        Icon: AlertCircle,   iconColor: "text-red-400",     pulse: true  };
    if (convStatus === "IN_PROGRESS")      return { ring: "ring-4 ring-yellow-400",     Icon: MessageCircle, iconColor: "text-yellow-400",  pulse: false };
    if (convStatus === "WAITING_CUSTOMER") return { ring: "ring-4 ring-blue-400",       Icon: Hourglass,     iconColor: "text-blue-400",    pulse: false };
    if (convStatus === "SCHEDULED")        return { ring: "ring-4 ring-purple-400",     Icon: Calendar,      iconColor: "text-purple-400",  pulse: false };
    if (convStatus === "CLOSED")           return { ring: "ring-2 ring-slate-600",      Icon: CheckCircle2,  iconColor: "text-slate-500",   pulse: false };

    // OPEN com termômetro circular: enche cyan→amarelo→laranja→vermelho conforme
    // passa o tempo desde a última INBOUND. Reflete urgência ANTES do cron SLA promover.
    if (convStatus === "OPEN") {
      // Sem mensagem recebida (criou manualmente, sem inbound) → cyan estático cheio
      if (!isInbound || !conv.lastMsg) {
        return {
          ring: "ring-4 ring-cyan-400",
          Icon: Sparkles, iconColor: "text-cyan-400", pulse: false,
          meter: { progress: 0, color: "#22d3ee" }, // cyan-400
        };
      }
      const minsOpen = Math.floor((Date.now() - new Date(conv.lastMsg.receivedAt).getTime()) / 60_000);
      // Oportunidades têm SLA mais curto. threshold = minutos para "100% urgente".
      const threshold = pipeline === "OPORTUNIDADES" ? 10 : 15;
      const progress  = Math.min(minsOpen / threshold, 1.2); // permite >1 (pulsando vermelho)
      // Cor por estágio do termômetro
      const color =
        progress >= 1     ? "#ef4444" :  // red-500
        progress >= 0.66  ? "#fb923c" :  // orange-400
        progress >= 0.33  ? "#facc15" :  // yellow-400
                            "#22d3ee";   // cyan-400
      const Icon: LucideIcon =
        progress >= 1    ? AlertCircle :
        progress >= 0.66 ? Clock :
        progress >= 0.33 ? Clock :
                           Sparkles;
      const iconColor =
        progress >= 1    ? "text-red-400" :
        progress >= 0.66 ? "text-orange-400" :
        progress >= 0.33 ? "text-yellow-400" :
                           "text-cyan-400";
      return {
        ring: "ring-0", // sem ring estático — o meter SVG faz o papel
        Icon, iconColor,
        pulse: progress >= 1,
        meter: { progress, color },
      };
    }

    // Fallback legacy (registros sem Conversation ainda — backfill pendente)
    const legacy = localAttendanceOverrides.get(conv.phone) ?? conv.lead?.attendanceStatus;
    if (legacy === "RESOLVED")    return { ring: "ring-2 ring-slate-600",  Icon: CheckCircle2,  iconColor: "text-slate-500",   pulse: false };
    if (legacy === "IN_PROGRESS") return { ring: "ring-4 ring-yellow-400", Icon: MessageCircle, iconColor: "text-yellow-400",  pulse: false };
    if (legacy === "SCHEDULED")   return { ring: "ring-4 ring-purple-400", Icon: Calendar,      iconColor: "text-purple-400",  pulse: false };

    // Prospecção: nós quem contactamos — só urgente se ELE respondeu (INBOUND)
    if (pipeline === "PROSPECCAO" && !isInbound) return { ring: "ring-1 ring-white/5", Icon: null, iconColor: "", pulse: false };

    // Sem mensagem recebida = sem urgência
    if (!isInbound) return { ring: "ring-1 ring-white/5", Icon: null, iconColor: "", pulse: false };

    // Calcula minutos aguardando
    const mins = Math.floor((Date.now() - new Date(conv.lastMsg!.receivedAt).getTime()) / 60_000);

    // Oportunidades: thresholds mais curtos (mais urgente)
    const yellowAt = pipeline === "OPORTUNIDADES" ? 3 : 5;
    const redAt    = pipeline === "OPORTUNIDADES" ? 10 : 20;

    if (mins >= redAt)    return { ring: "ring-2 ring-red-500",    Icon: Hourglass, iconColor: "text-red-400",    pulse: true  };
    if (mins >= yellowAt) return { ring: "ring-2 ring-yellow-500", Icon: Hourglass, iconColor: "text-yellow-400", pulse: false };
    return                       { ring: "ring-2 ring-green-500",  Icon: Hourglass, iconColor: "text-green-400",  pulse: false };
  }

  // Parse notes into individual entries for display
  // Date format used by handleAddNote: "DD/MM/YY HH:MM"
  // Notas começando com "📅 " são agendamentos automáticos → tipo SCHEDULED
  // (renderizados em roxo). Demais são tipo STANDARD (âmbar).
  // Lead/Oportunidade ativos da conversa selecionada — usado tanto pelos
  // chips do header quanto pelo menu + Ações. Considera ativo quando o
  // pipeline existe E o stage atual NÃO é final (encerrado/ganho/perdido).
  const { isActiveLead, isActiveOportunidade } = useMemo(() => {
    const leadPipe  = selectedConv?.lead?.pipeline;
    const leadStage = selectedConv?.lead?.pipelineStage;
    const isStageFinal = !!(leadStage && finalStageNames.includes(leadStage));
    return {
      isActiveLead:         leadPipe === "LEADS" && !isStageFinal,
      isActiveOportunidade: leadPipe === "OPORTUNIDADES" && !isStageFinal,
    };
  }, [selectedConv?.lead?.pipeline, selectedConv?.lead?.pipelineStage, finalStageNames]);

  const parsedNotes = useMemo(() => {
    if (!leadNotes) return [];
    return leadNotes.split(/\n\n+/).map((entry) => {
      const match = entry.match(/^\[(.+?)\]\s*([\s\S]*)$/);
      let dateStr: string | null = null;
      let dateObj: Date | null = null;
      let text: string;
      if (match) {
        dateStr = match[1];
        const m = dateStr.match(/^(\d{2})\/(\d{2})\/(\d{2,4})\s+(\d{1,2}):(\d{2})$/);
        if (m) {
          const [, dd, mm, yy, hh, mi] = m;
          const year = yy.length === 2 ? 2000 + parseInt(yy, 10) : parseInt(yy, 10);
          dateObj = new Date(year, parseInt(mm, 10) - 1, parseInt(dd, 10), parseInt(hh, 10), parseInt(mi, 10));
        }
        text = match[2].trim();
      } else {
        text = entry.trim();
      }
      // Detecta marcador no início → escolhe tipo (cor/ícone próprios na UI).
      // STANDARD     → amarelo (nota manual)
      // SCHEDULED    → roxo    (📅 agendamento)
      // TICKET       → laranja (🎫 chamado aberto, ✅ chamado resolvido)
      // OPP          → âmbar/verde/vermelho (💰 / 🏆 / ❌)
      // LEAD         → azul    (🎯 / ➡️)
      let noteType: NoteType = "STANDARD";
      if (text.startsWith("📅 "))      noteType = "SCHEDULED";
      else if (text.startsWith("🎫 ")) noteType = "TICKET_OPENED";
      else if (text.startsWith("✅ ")) noteType = "TICKET_CLOSED";
      else if (text.startsWith("💰 ")) noteType = "OPP_CREATED";
      else if (text.startsWith("🏆 ")) noteType = "OPP_WON";
      else if (text.startsWith("❌ ")) noteType = "OPP_LOST";
      else if (text.startsWith("🎯 ")) noteType = "LEAD_CREATED";
      else if (text.startsWith("➡️ ")) noteType = "LEAD_MOVED";

      // Extrai meta embutida no formato " [key=value]" — usado pra linkar
      // pro recurso no CRM (ticketId, leadId). Limpa do texto exibido.
      const meta: Record<string, string> = {};
      const cleanedText = text.replace(/\s*\[(\w+)=([^\]]+)\]/g, (_m, k, v) => {
        meta[k] = v;
        return "";
      }).trim();

      return { date: dateStr, dateObj, text: cleanedText, noteType, meta };
    }).filter((n) => n.text);
  }, [leadNotes]);

  // Unified timeline: messages + internal notes sorted chronologically.
  // Notes without a parseable date go at the very top (legacy entries).
  const timelineItems = useMemo(() => {
    type TLMsg = { kind: "msg"; date: Date; msg: WaMessage };
    type TLNote = {
      kind: "note"; date: Date | null; text: string; dateLabel: string | null;
      noteType: NoteType; meta: Record<string, string>;
    };
    const msgs: TLMsg[] = convMessages.map((m) => ({ kind: "msg", date: new Date(m.receivedAt), msg: m }));
    const notes: TLNote[] = parsedNotes.map((n) => ({
      kind: "note", date: n.dateObj, text: n.text, dateLabel: n.date, noteType: n.noteType, meta: n.meta,
    }));
    const merged: (TLMsg | TLNote)[] = [...msgs, ...notes];
    merged.sort((a, b) => {
      // Notes without date → keep at top (oldest)
      const ta = a.date ? a.date.getTime() : -Infinity;
      const tb = b.date ? b.date.getTime() : -Infinity;
      return ta - tb;
    });
    return merged;
  }, [convMessages, parsedNotes]);

  // Cabeçalho da conversa: no computador as ações ficam em linha à direita; no
  // celular elas viram um painel que o botão ⋮ abre — assim o nome do contato
  // volta a aparecer, que é a informação mais importante do topo.
  const headerActionsCls = isMobile
    ? `absolute right-2 top-full z-40 mt-1 max-w-[92vw] flex flex-wrap items-center justify-end gap-1.5 rounded-xl border border-[#1e2d45] bg-[#0d1525] p-2 shadow-2xl ${showHeaderActions ? "" : "hidden"}`
    : "flex items-center gap-1.5 flex-shrink-0";

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header — no celular some quando a conversa está aberta: a tela inteira
          vira a conversa, como num app de mensagem. */}
      <div
        className="px-4 md:px-6 pt-4 md:pt-5 pb-3 flex-shrink-0 border-b border-[#1e2d45]"
        style={{ display: isMobile && selectedConv ? "none" : undefined }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-white font-bold text-lg md:text-xl">🗨️ Mensagens</h1>
            <p className="text-slate-500 text-xs md:text-sm mt-0.5">
              {conversations.length} conversa{conversations.length !== 1 ? "s" : ""} recente{conversations.length !== 1 ? "s" : ""}
              {serverSearchResults.length > 0 && (
                <span className="ml-1 text-indigo-400">· +{serverSearchResults.filter((c) => !conversations.some((x) => x.phone === c.phone)).length} no histórico</span>
              )}
              {serverSearchLoading && <span className="ml-1 text-slate-600">· buscando…</span>}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {/* Indicadores de instância — ocultos no mobile para economizar espaço */}
            <div className="hidden sm:flex items-center gap-2">
              {instances.slice(0, 4).map((inst) => {
                const s = INSTANCE_STATUS[inst.status] ?? INSTANCE_STATUS.DISCONNECTED;
                return (
                  <div
                    key={inst.id}
                    title={`${inst.instanceName} — ${s.label}`}
                    className="flex items-center gap-1.5 bg-[#0f1623] border border-[#1e2d45] rounded-full px-2.5 py-1"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${s.dot}`} />
                    <span className="text-slate-400 text-[11px] max-w-[80px] truncate">{instDisplay(inst.instanceName)}</span>
                  </div>
                );
              })}
              {instances.length > 4 && (
                <span className="text-slate-600 text-[11px]">+{instances.length - 4}</span>
              )}
            </div>
            {modoAtendimento !== "VISAO" && (
              <button
                onClick={() => { setShowNewConv(!showNewConv); setNewConvError(null); }}
                title="Nova conversa"
                className={`flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${showNewConv ? "bg-indigo-600 border-indigo-500 text-white" : "bg-[#0f1623] border-[#1e2d45] text-slate-300 hover:text-white hover:border-slate-500"}`}
              >
                ✉️ <span className="hidden sm:inline">Nova</span>
              </button>
            )}
            <Link
              href="/configuracoes?secao=instancias"
              className="px-2.5 md:px-3 py-1.5 rounded-lg bg-[#0f1623] border border-[#1e2d45] text-slate-400 hover:text-white text-xs transition-colors"
              title="Instâncias"
            >
              ⚙️ <span className="hidden sm:inline">Instâncias</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Formulário Nova Conversa — escondido em modo Visão */}
      {showNewConv && modoAtendimento !== "VISAO" && (
        <div className="mx-6 mt-3 flex-shrink-0 bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-4">
          <p className="text-indigo-300 text-xs font-semibold mb-3">✉️ Iniciar nova conversa</p>
          <form onSubmit={handleNewConv} className="space-y-2">
            <input
              autoFocus
              type="text"
              value={newConvPhone}
              onChange={(e) => setNewConvPhone(e.target.value)}
              placeholder="Telefone (ex: 55119...)"
              className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
            />
            <textarea
              value={newConvMsg}
              onChange={(e) => setNewConvMsg(e.target.value)}
              placeholder="Mensagem..."
              rows={2}
              className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500 resize-none"
            />
            {instances.length > 1 && (
              <select
                value={newConvInstanceId}
                onChange={(e) => setNewConvInstanceId(e.target.value)}
                className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              >
                <option value="">Instância automática (conectada)</option>
                {instances.filter((i) => i.status === "CONNECTED").map((i) => (
                  <option key={i.id} value={i.id}>{instDisplay(i.instanceName)}</option>
                ))}
              </select>
            )}
            {newConvError && <p className="text-red-400 text-xs">{newConvError}</p>}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={sendingNewConv || !newConvPhone.trim() || !newConvMsg.trim()}
                className="flex-1 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-50 transition-colors"
              >
                {sendingNewConv ? "Enviando..." : "Enviar →"}
              </button>
              <button
                type="button"
                onClick={() => { setShowNewConv(false); setNewConvPhone(""); setNewConvMsg(""); setNewConvError(null); }}
                className="px-3 py-1.5 rounded-lg bg-[#0f1623] border border-[#1e2d45] text-slate-400 text-xs hover:text-white transition-colors"
              >
                Cancelar
              </button>
            </div>
          </form>
        </div>
      )}

      {instances.length === 0 && (
        <div className="mx-6 mt-4 flex-shrink-0 bg-yellow-500/5 border border-yellow-500/20 rounded-xl p-4 flex items-center gap-3">
          <span className="text-xl">⚠️</span>
          <div className="flex-1">
            <div className="text-yellow-400 font-semibold text-sm">Nenhuma instância configurada</div>
            <div className="text-slate-500 text-xs mt-0.5">Configure um número WhatsApp para começar a receber mensagens.</div>
          </div>
          <Link href="/configuracoes?secao=instancias" className="px-3 py-1.5 rounded-lg bg-yellow-500/15 text-yellow-400 text-xs font-medium hover:bg-yellow-500/25 transition-colors flex-shrink-0">
            Configurar →
          </Link>
        </div>
      )}

      {/* Body */}
      <div className="flex flex-1 overflow-hidden">
        {/* Conversation list
            Desktop: sempre visível, largura fixa 300px.
            Mobile: ocupa 100% quando sem conversa; some quando conversa aberta. */}
        <div
          className="border-r border-[#1e2d45] flex flex-col overflow-hidden flex-shrink-0"
          style={{
            width:    isMobile ? (selectedConv ? "0" : "100%") : "300px",
            minWidth: isMobile ? (selectedConv ? "0" : "100%") : "300px",
            display:  isMobile && selectedConv ? "none" : undefined,
          }}
        >

          {/* ── Busca + botão de filtro ── */}
          <div className="px-3 pt-3 pb-2 flex-shrink-0">
            <div className="flex gap-2">
              {/* Campo de busca — autoComplete="new-password" suprime o dropdown
                  nativo do browser em todos os navegadores, inclusive Safari/iOS */}
              <input
                type="text"
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por nome ou telefone..."
                className="flex-1 min-w-0 bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
              />

              {/* Botão filtro */}
              {(() => {
                const hasFilter = !!(statusFilter || instanceFilter || hideGroups);
                const activeCount = (statusFilter ? 1 : 0) + (instanceFilter ? 1 : 0) + (hideGroups ? 1 : 0);
                return (
                  <button
                    onClick={() => setShowFilters(!showFilters)}
                    title="Filtros"
                    className={`relative flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                      showFilters || hasFilter
                        ? "bg-indigo-600 text-white"
                        : "bg-[#0f1623] border border-[#1e2d45] text-slate-400 hover:text-white hover:border-slate-600"
                    }`}
                  >
                    {/* Ícone funil SVG */}
                    <svg viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5">
                      <path d="M1.5 2A.5.5 0 0 1 2 1.5h12a.5.5 0 0 1 .354.854l-4.5 4.5A.5.5 0 0 1 9.5 7v5.5a.5.5 0 0 1-.276.447l-3 1.5A.5.5 0 0 1 5.5 14V7a.5.5 0 0 1-.146-.354l-4.5-4.5A.5.5 0 0 1 1.5 2z"/>
                    </svg>
                    {/* Badge de filtros ativos */}
                    {activeCount > 0 && (
                      <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-red-500 text-white text-[8px] font-bold flex items-center justify-center">
                        {activeCount}
                      </span>
                    )}
                  </button>
                );
              })()}
            </div>

            {/* Painel de filtros — abre/fecha */}
            {showFilters && (
              <div className="mt-2 bg-[#0c1220] border border-[#1e2d45] rounded-xl overflow-hidden">

                {/* Status de atendimento */}
                <div className="px-3 pt-3 pb-2">
                  <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-2">Atendimento</p>
                  <div className="grid grid-cols-2 gap-1">
                    {([
                      { key: "",           label: "Todos",       Icon: MessageSquare, dim: "text-slate-400" },
                      { key: "URGENT",     label: "Urgente",     Icon: AlertCircle,   dim: "text-red-400",    count: filterCounts.URGENT },
                      { key: "UNANSWERED", label: "Sem resposta",Icon: Clock,         dim: "text-yellow-400", count: filterCounts.UNANSWERED },
                      { key: "MINE",       label: "Minhas",      Icon: User,          dim: "text-indigo-400", count: filterCounts.MINE },
                      { key: "UNASSIGNED", label: "Sem depto",   Icon: Hourglass,     dim: "text-rose-400",   count: filterCounts.UNASSIGNED },
                      { key: "IN_PROGRESS",label: "Em atend.",   Icon: MessageCircle, dim: "text-blue-400",   count: filterCounts.IN_PROGRESS },
                      { key: "AI",         label: "IA atendeu",  Icon: Bot,           dim: "text-cyan-400",   count: filterCounts.AI },
                      { key: "RESOLVED",   label: "Resolvidos",  Icon: CheckCircle2,  dim: "text-green-400",  count: filterCounts.RESOLVED },
                      { key: "SCHEDULED",  label: "Agendados",   Icon: Calendar,      dim: "text-purple-400", count: filterCounts.SCHEDULED },
                      { key: "CLIENTS",    label: "Clientes",    Icon: Star,          dim: "text-amber-400",  count: filterCounts.CLIENTS },
                      { key: "NO_LEAD",    label: "Entrada",     Icon: Inbox,         dim: "text-slate-400",  count: filterCounts.NO_LEAD },
                    ]).map(({ key, label, Icon, dim, count }) => {
                      const isActive = statusFilter === key;
                      return (
                        <button
                          key={key}
                          onClick={() => setStatusFilter(key)}
                          className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                            isActive
                              ? "bg-indigo-600 text-white"
                              : "hover:bg-white/5 text-slate-500 hover:text-slate-300"
                          }`}
                        >
                          <Icon className={`w-3.5 h-3.5 ${isActive ? "text-white" : dim}`} strokeWidth={2.25} />
                          <span className={`flex-1 text-left ${isActive ? "text-white" : dim}`}>{label}</span>
                          {count !== undefined && count > 0 && (
                            <span className={`text-[9px] font-bold px-1 rounded-full ${isActive ? "bg-white/20 text-white" : "bg-white/8 text-slate-500"}`}>
                              {count}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Instâncias */}
                {conversationInstances.length > 0 && (
                  <div className="px-3 pb-3 border-t border-[#1e2d45] pt-2">
                    <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-2">Instância WhatsApp</p>
                    <div className="flex flex-col gap-1">
                      <button
                        onClick={() => setInstanceFilter("")}
                        className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                          instanceFilter === "" ? "bg-indigo-600 text-white" : "hover:bg-white/5 text-slate-500 hover:text-slate-300"
                        }`}
                      >
                        <span>📱</span>
                        <span>Todas as instâncias</span>
                      </button>
                      {conversationInstances.map((name) => (
                        <button
                          key={name}
                          onClick={() => setInstanceFilter(instanceFilter === name ? "" : name)}
                          className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                            instanceFilter === name ? "bg-indigo-600 text-white" : "hover:bg-white/5 text-slate-500 hover:text-slate-300"
                          }`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${instanceFilter === name ? "bg-white" : "bg-slate-600"}`} />
                          <span>{instDisplay(name)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Conversas bloqueadas (escondidas) — abrir pra desbloquear */}
                <div className="px-3 pb-3 border-t border-[#1e2d45] pt-2">
                  <button
                    onClick={() => { setShowBlockedModal(true); loadBlockedConversations(); }}
                    className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium text-slate-500 hover:bg-white/5 hover:text-slate-300 transition-colors w-full"
                  >
                    <Ban className="w-3.5 h-3.5 text-rose-400" strokeWidth={2.25} />
                    <span className="flex-1 text-left">Conversas bloqueadas</span>
                  </button>
                </div>

                {/* Instâncias visíveis — só super admin na visão global */}
                {canManageVisibleInstances && (
                  <div className="px-3 pb-3 border-t border-[#1e2d45] pt-2">
                    <button
                      onClick={() => { setShowVisibleInstModal(true); loadVisibleInstances(); }}
                      className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium text-slate-500 hover:bg-white/5 hover:text-slate-300 transition-colors w-full"
                    >
                      <Eye className="w-3.5 h-3.5 text-indigo-400" strokeWidth={2.25} />
                      <span className="flex-1 text-left">Instâncias visíveis</span>
                    </button>
                  </div>
                )}

                {/* Ocultar grupos */}
                <div className="px-3 pb-3 border-t border-[#1e2d45] pt-2">
                  <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-2">Grupos</p>
                  <button
                    onClick={toggleHideGroups}
                    className={`flex items-center gap-2 w-full px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                      hideGroups
                        ? "bg-indigo-600 text-white"
                        : "hover:bg-white/5 text-slate-500 hover:text-slate-300"
                    }`}
                  >
                    <Users className={`w-3.5 h-3.5 ${hideGroups ? "text-white" : "text-slate-500"}`} strokeWidth={2.25} />
                    <span className="flex-1 text-left">Ocultar grupos</span>
                    <span className={`w-7 h-4 rounded-full flex items-center transition-colors ${hideGroups ? "bg-indigo-400" : "bg-slate-700"}`}>
                      <span className={`w-3 h-3 rounded-full bg-white shadow transition-transform mx-0.5 ${hideGroups ? "translate-x-3" : "translate-x-0"}`} />
                    </span>
                  </button>
                </div>

                {/* Rodapé com limpar */}
                {(statusFilter || instanceFilter || hideGroups) && (
                  <div className="px-3 py-2 border-t border-[#1e2d45] flex items-center justify-between">
                    <span className="text-slate-600 text-[10px]">
                      {filteredConvs.length} de {conversations.length}
                    </span>
                    <button
                      onClick={() => { setStatusFilter(""); setInstanceFilter(""); setHideGroups(false); localStorage.setItem("wa_hide_groups", "0"); }}
                      className="text-[10px] text-indigo-400 hover:text-indigo-300 font-medium"
                    >
                      Limpar filtros ✕
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Indicador compacto de filtro ativo (quando painel fechado) */}
            {!showFilters && (statusFilter || instanceFilter || hideGroups) && (
              <div className="flex items-center justify-between mt-1.5">
                <span className="text-slate-600 text-[10px]">
                  {filteredConvs.length} de {conversations.length} conversas
                  {hideGroups && <span className="ml-1 text-indigo-400">· sem grupos</span>}
                </span>
                <button
                  onClick={() => { setStatusFilter(""); setInstanceFilter(""); setHideGroups(false); localStorage.setItem("wa_hide_groups", "0"); }}
                  className="text-[10px] text-indigo-400 hover:text-indigo-300"
                >
                  Limpar ✕
                </button>
              </div>
            )}
          </div>

          {filteredConvs.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-6 text-center">
              <div>
                <div className="text-3xl mb-2">📭</div>
                <div className="text-slate-500 text-sm">
                  {conversations.length === 0 ? "Nenhuma mensagem recebida ainda." : "Nenhum resultado."}
                </div>
              </div>
            </div>
          ) : (
            <div
              ref={convListRef}
              className="flex-1 overflow-y-auto divide-y divide-[#1e2d45]/50 flex flex-col"
              style={{ paddingBottom: isCompact ? 68 : undefined }}
            >
              {filteredConvs.map((conv) => {
                const instanceName = conv.lastMsg?.instance?.instanceName;
                const isSelected = selectedConv?.phone === conv.phone;
                const { ring, Icon, iconColor, pulse, meter } = getUrgencyRing(conv);
                // Grupos: verificar se aguarda resposta nossa (último INBOUND de participante não-instância)
                const isGroupConvItem = conv.phone.includes("@g.us");
                const groupWaiting = isGroupConvItem && conv.lastMsg?.direction === "INBOUND" && (() => {
                  const p = resolveParticipant(conv.lastMsg?.participantPhone ?? null);
                  return p ? !p.isOurs : false;
                })();
                return (
                  <div
                    key={conv.phone}
                    data-conv-phone={conv.phone}
                    className={`relative group/item w-full text-left px-4 py-3 hover:bg-white/[0.03] transition-colors cursor-pointer border-l-2 ${
                      isSelected
                        ? "bg-indigo-500/10 border-l-indigo-500"
                        : "border-l-transparent"
                    }`}
                    onClick={() => loadConversation(conv)}
                  >
                    {/* Botão rápido: Resolvido (aparece no hover quando não resolvido e última msg é inbound) */}
                    {conv.lastMsg?.direction === "INBOUND" && conv.lead?.attendanceStatus !== "RESOLVED" && (
                      <button
                        onClick={(e) => quickResolve(e, conv)}
                        title="Marcar como resolvido"
                        className="absolute top-2 right-2 opacity-0 group-hover/item:opacity-100 transition-opacity z-10 w-6 h-6 rounded-full bg-green-500/20 border border-green-500/40 text-green-400 hover:bg-green-500/40 flex items-center justify-center"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={2.5} />
                      </button>
                    )}

                        {/* Linha 1: avatar-col + nome + horário */}
                        <div className="flex items-start justify-between mb-1">
                          <div className="flex items-start gap-2.5 min-w-0">

                            {/* Avatar: termômetro circular (OPEN) ou anel estático + ícone Lucide */}
                            <div className="flex flex-col items-center gap-0.5 flex-shrink-0 w-8">
                              {meter ? (
                                <UrgencyMeter progress={meter.progress} color={meter.color} pulse={pulse}>
                                  <ConvPhoto phone={conv.phone} hasPhoto={!!avatarByPhone[conv.phone]} size={25} fallback={conv.phone.slice(-2)} />
                                </UrgencyMeter>
                              ) : (
                                <div className={`w-8 h-8 rounded-full bg-[#1e2d45] flex items-center justify-center overflow-hidden text-[11px] font-bold text-slate-300 ${ring} ${pulse ? "animate-pulse" : ""}`}>
                                  <ConvPhoto phone={conv.phone} hasPhoto={!!avatarByPhone[conv.phone]} size={32} fallback={conv.phone.slice(-2)} />
                                </div>
                              )}
                              {Icon && (
                                <Icon className={`w-3 h-3 ${iconColor}`} strokeWidth={2.5} />
                              )}
                            </div>

                            {/* Nome + telefone */}
                            <div className="min-w-0 pt-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="text-white text-[13px] font-semibold truncate leading-tight">
                                  {groupNameOverrides[conv.phone] ?? conv.companyContact?.name ?? conv.lead?.name ?? conv.phone}
                                </span>
                                {conv.phone.includes("@g.us") && (
                                  <span title="Grupo" className="flex-shrink-0">
                                    <Users className="w-3 h-3 text-slate-400" strokeWidth={2.5} />
                                  </span>
                                )}
                                {groupWaiting && (
                                  <span title="Aguardando resposta" className="flex-shrink-0">
                                    <Hourglass className="w-3 h-3 text-yellow-400" strokeWidth={2.5} />
                                  </span>
                                )}
                                {conv.companyContact?.company && (
                                  <span title={`Cliente: ${conv.companyContact.company.name}`} className="flex-shrink-0">
                                    <Star className="w-3 h-3 text-amber-400 fill-amber-400/30" strokeWidth={2.5} />
                                  </span>
                                )}
                              </div>
                              {(conv.lead?.name || conv.companyContact?.name) && !conv.phone.includes("@g.us") && (
                                <div className="text-slate-600 text-[10px] leading-tight">{formatPhone(conv.phone)}</div>
                              )}
                              {conv.companyContact?.company && (
                                <div className="text-amber-400/70 text-[10px] leading-tight truncate">
                                  🏢 {conv.companyContact.company.name}
                                </div>
                              )}
                              {!conv.companyContact?.company && (conv.phone.includes("@g.us") || (conv.companyContact && !conv.lead)) && (
                                <div className="text-slate-600 text-[10px] leading-tight italic">🏢 Cliente indefinido</div>
                              )}

                              {/* Chip de status da Conversation (Sprint 3) */}
                              {conv.conversation && (() => {
                                const currentStatus: ConvStatus = (displayConvStatus(conv) ?? conv.conversation.status) as ConvStatus;
                                const meta = CONV_STATUS_META[currentStatus];
                                const showAiBadge = conv.lastOutboundByAI && currentStatus !== "CLOSED";
                                return (
                                  <div className="flex items-center gap-1 mt-0.5">
                                    <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${meta.dot}`} />
                                    <span className="text-[10px] text-slate-500 truncate">{meta.label}</span>
                                    {showAiBadge && (
                                      <span
                                        title="Última resposta foi do agente de IA — ninguém da equipe assumiu ainda"
                                        className="flex items-center gap-0.5 flex-shrink-0 text-[9px] font-semibold text-cyan-300 bg-cyan-500/10 border border-cyan-500/25 rounded-full px-1 leading-none py-0.5"
                                      >
                                        <Bot className="w-2.5 h-2.5" strokeWidth={2.5} /> IA
                                      </span>
                                    )}
                                    {(() => {
                                      const fu = followUpChip(conv.conversation);
                                      return fu ? (
                                        <span title={fu.title} className={`flex-shrink-0 text-[9px] font-semibold border rounded-full px-1.5 leading-none py-0.5 ${fu.cls}`}>
                                          {fu.label}
                                        </span>
                                      ) : null;
                                    })()}
                                  </div>
                                );
                              })()}
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-0.5 flex-shrink-0 ml-2 pt-0.5">
                            <span className="text-slate-600 text-[10px]">
                              {conv.lastMsg ? formatTime(conv.lastMsg.receivedAt) : ""}
                            </span>
                            {conv.conversation && conv.conversation.unreadCount > 0 && (
                              <span className="text-[9px] font-bold bg-emerald-500 text-white px-1.5 py-0.5 rounded-full min-w-[16px] text-center leading-none">
                                {conv.conversation.unreadCount > 99 ? "99+" : conv.conversation.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Linha 2: prévia da mensagem */}
                        {conv.lastMsg && (() => {
                          const MEDIA_PFX = ["🎵","🎤","🖼️","🎥","📎","😄","📍","👤"];
                          const isMed = MEDIA_PFX.some(p => conv.lastMsg!.body?.startsWith(p));
                          const isGroupItem = conv.phone.includes("@g.us");

                          // Para grupos: descobre quem enviou a última mensagem
                          let senderPrefix = "";
                          let senderColor = "text-slate-500";
                          if (isGroupItem) {
                            if (conv.lastMsg.direction === "OUTBOUND") {
                              // OUTBOUND de número da equipe (nosso, sem instância) →
                              // mostra o nome da pessoa; senão o padrão "→ Você:".
                              const teamP = conv.lastMsg.participantPhone
                                ? resolveParticipant(conv.lastMsg.participantPhone, null)
                                : null;
                              senderPrefix = teamP && !teamP.isInstance ? `→ ${teamP.label}: ` : "→ Você: ";
                            } else {
                              const participant = resolveParticipant(conv.lastMsg.participantPhone ?? null);
                              if (participant?.isOurs) {
                                senderPrefix = `→ ${participant.label}: `;
                                senderColor = "text-indigo-400/80";
                              } else if (participant) {
                                senderPrefix = `${participant.label}: `;
                                senderColor = groupWaiting ? "text-yellow-500/80" : "text-slate-400";
                              }
                            }
                          } else if (conv.lastMsg.direction === "OUTBOUND") {
                            senderPrefix = "→ ";
                          }

                          return (
                            <div className={`text-[11px] truncate pl-[42px] ${isMed ? "text-slate-600 italic" : "text-slate-500"}`}>
                              {senderPrefix && (
                                <span className={`font-medium ${senderColor}`}>{senderPrefix}</span>
                              )}
                              {conv.lastMsg.body}
                            </div>
                          );
                        })()}

                        {/* Linha 3: pipeline + instância + responsável */}
                        <div className="flex items-center gap-1.5 mt-1.5 pl-[42px] flex-wrap">
                          {conv.lead?.pipeline ? (
                            <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${PIPELINE_BADGE[conv.lead.pipeline] ?? "text-slate-400 bg-white/5"}`}>
                              {PIPELINE_LABEL[conv.lead.pipeline] ?? conv.lead.pipeline}
                              {conv.lead.pipelineStage ? ` · ${conv.lead.pipelineStage}` : ""}
                            </span>
                          ) : (
                            <span className="text-[10px] text-slate-600 bg-white/5 px-1.5 py-0.5 rounded-full">Sem tipo</span>
                          )}
                          {instanceName && (
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full border font-medium ${getInstanceBadgeColor(instanceName)}`}>
                              {instDisplay(instanceName)}
                            </span>
                          )}
                          {/* Responsável: chip compacto com inicial do atendente.
                              Quando é o usuário atual, fica destacado em índigo.
                              Funciona igual para conversas individuais e grupos. */}
                          {(() => {
                            const assigneeFromOverride = convAssigneeOverride.get(conv.phone);
                            const assignee = convAssigneeOverride.has(conv.phone)
                              ? assigneeFromOverride ?? null
                              : conv.conversation?.assignee ?? null;
                            const setorName = conv.conversation?.setor?.name;
                            if (!assignee && !setorName) return null;
                            const isMine = assignee?.id === currentUserId;
                            const initial = assignee?.name?.charAt(0).toUpperCase();
                            return (
                              <span
                                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full border flex items-center gap-1 ${
                                  isMine
                                    ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/25"
                                    : assignee
                                      ? "bg-yellow-500/10 text-yellow-300 border-yellow-500/20"
                                      : "bg-violet-500/10 text-violet-300 border-violet-500/20"
                                }`}
                                title={
                                  assignee
                                    ? `${isMine ? "Sua conversa" : `Responsável: ${assignee.name}`}${setorName ? ` · ${setorName}` : ""}`
                                    : `Setor: ${setorName} · sem atendente`
                                }
                              >
                                {assignee ? (
                                  <>
                                    <span className="w-3 h-3 rounded-full bg-white/15 flex items-center justify-center text-[8px] font-bold">
                                      {initial}
                                    </span>
                                    {isMine ? "Você" : assignee.name.split(" ")[0]}
                                  </>
                                ) : (
                                  <>
                                    <Building2 className="w-2.5 h-2.5" strokeWidth={2.5} />
                                    {setorName}
                                  </>
                                )}
                              </span>
                            );
                          })()}
                        </div>
                  </div>
                );
              })}
              {/* Sentinela / "carregar mais" — só fora da busca (a busca já
                  cobre o histórico inteiro server-side). */}
              {search.trim().length < 2 && convHasMore && (
                <div ref={loadMoreRef} className="py-3 flex items-center justify-center">
                  <button
                    onClick={loadMore}
                    disabled={loadingMore}
                    className="text-xs text-slate-400 hover:text-white px-3 py-1.5 rounded-lg border border-[#1e2d45] bg-[#0f1623] disabled:opacity-50 transition-colors"
                  >
                    {loadingMore ? "Carregando…" : "Carregar mais conversas"}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Conversation detail
            Desktop: sempre visível como flex-1.
            Mobile: some quando nenhuma conversa estiver aberta. */}
        <div
          className="flex-1 flex flex-col overflow-hidden relative"
          style={{
            display: isMobile && !selectedConv ? "none" : undefined,
            // Tablet: a barra de baixo segue na tela (lá não escondemos, porque
            // não existe o botão "voltar" pra trazê-la de volta).
            paddingBottom: isCompact && !isMobile ? 68 : undefined,
          }}
        >
          {!selectedConv ? (
            <div className="flex-1 flex items-center justify-center text-center p-8">
              <div>
                <div className="text-5xl mb-4">💬</div>
                <div className="text-white font-semibold mb-2">Selecione uma conversa</div>
                <div className="text-slate-500 text-sm">Clique em um contato à esquerda para ver as mensagens.</div>
              </div>
            </div>
          ) : (
            <>
              {/* Conv header */}
              <div className="relative px-3 md:px-5 py-2.5 md:py-3.5 border-b border-[#1e2d45] flex items-center justify-between flex-shrink-0 gap-2">
                {/* Botão voltar — apenas mobile */}
                <button
                  className="md:hidden flex-shrink-0 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
                  onClick={() => setSelectedConv(null)}
                  title="Voltar"
                >
                  <svg viewBox="0 0 20 20" fill="currentColor" className="w-5 h-5">
                    <path fillRule="evenodd" d="M12.707 5.293a1 1 0 010 1.414L9.414 10l3.293 3.293a1 1 0 01-1.414 1.414l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 0z" clipRule="evenodd"/>
                  </svg>
                </button>
                {/* Nome / edição */}
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  {/* Foto do contato / grupo — só aparece quando existe
                      (sem foto o cabeçalho segue como sempre foi) */}
                  {avatarByPhone[selectedConv.phone] && (
                    <button
                      onClick={() => refreshAvatar(selectedConv.phone)}
                      disabled={refreshingAvatar}
                      title="Clique para atualizar a foto pelo WhatsApp"
                      className={`flex-shrink-0 rounded-full transition-opacity hover:opacity-80 ${refreshingAvatar ? "animate-pulse" : ""}`}
                    >
                      <ConvPhoto phone={selectedConv.phone} hasPhoto size={36} fallback={null} bust={avatarBust} />
                    </button>
                  )}
                  {editingName ? (
                    <form onSubmit={handleSaveName} className="flex items-center gap-2">
                      <input
                        autoFocus
                        type="text"
                        value={leadName}
                        onChange={(e) => setLeadName(e.target.value)}
                        placeholder="Nome do lead..."
                        className="bg-[#0f1623] border border-indigo-500 rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-600 focus:outline-none"
                      />
                      <button type="submit" disabled={savingName} className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-500 disabled:opacity-50">
                        {savingName ? "..." : "Salvar"}
                      </button>
                      <button type="button" onClick={() => setEditingName(false)} className="text-slate-500 text-xs hover:text-white">
                        Cancelar
                      </button>
                    </form>
                  ) : (
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-white font-semibold truncate">
                          {groupNameOverrides[selectedConv.phone] ?? selectedConv.companyContact?.name ?? selectedConv.lead?.name ?? selectedConv.phone}
                        </span>
                        {/* Refresh nome do grupo */}
                        {selectedConv.phone.includes("@g.us") && (
                          <button
                            onClick={async () => {
                              setRefreshingGroupName(true);
                              try {
                                const res = await fetch("/api/whatsapp/group-name", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ groupJid: selectedConv.phone, companyId: selectedConv.companyId }),
                                });
                                if (res.ok) {
                                  const { name } = await res.json();
                                  // Atualiza o mapa local — lista da esquerda + cabeçalho sem router.refresh()
                                  setGroupNameOverrides((prev) => ({ ...prev, [selectedConv.phone]: name }));
                                } else {
                                  const d = await res.json().catch(() => ({}));
                                  alert(d.error ?? "Não foi possível buscar o nome do grupo");
                                }
                              } catch {
                                alert("Erro de conexão ao buscar nome do grupo");
                              } finally {
                                setRefreshingGroupName(false);
                              }
                            }}
                            disabled={refreshingGroupName}
                            className="text-slate-600 hover:text-slate-300 text-xs flex-shrink-0 disabled:animate-spin disabled:opacity-50"
                            title="Atualizar nome do grupo"
                          >
                            🔄
                          </button>
                        )}
                        {!selectedConv.phone.includes("@g.us") && (
                        <button
                          onClick={() => { setLeadName(selectedConv.lead?.name ?? ""); setEditingName(true); }}
                          className="text-slate-600 hover:text-slate-400 text-xs flex-shrink-0"
                          title="Editar nome"
                        >
                          ✏️
                        </button>
                        )}
                      </div>

                      {/* Badge de responsável: setor + atendente. Funciona igual
                          para conversas individuais e grupos. Se não houver
                          atribuição, mostra "Sem responsável" em cinza. */}
                      {(() => {
                        const conv = selectedConv.conversation;
                        if (!conv) return null;
                        const assignee = convAssigneeOverride.has(selectedConv.phone)
                          ? convAssigneeOverride.get(selectedConv.phone) ?? null
                          : conv.assignee;
                        const isMine = assignee?.id === currentUserId;
                        const setorName = conv.setor?.name;
                        const hasAny = assignee || setorName;
                        return (
                          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                            {/* Setor */}
                            {setorName && (
                              <span
                                className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-300 border border-violet-500/20 flex items-center gap-1"
                                title="Setor responsável"
                              >
                                <Building2 className="w-2.5 h-2.5" strokeWidth={2.5} />
                                {setorName}
                              </span>
                            )}
                            {/* Chip de Chamado aberto — visível quando há
                                ticket vinculado e não fechado. Click leva pro
                                /chamados/:id pra inspeção rápida. */}
                            {hasTicketsModule && openTicket && openTicket.status !== "RESOLVED" && openTicket.status !== "CLOSED" && (
                              <Link
                                href={`/chamados/${openTicket.id}`}
                                title={`Chamado #${openTicket.id.slice(-6)}: ${openTicket.title}`}
                                className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-orange-500/15 text-orange-300 border border-orange-500/25 flex items-center gap-1 hover:bg-orange-500/25 transition-colors max-w-[180px]"
                              >
                                <Ticket className="w-2.5 h-2.5 flex-shrink-0" strokeWidth={2.5} />
                                <span className="truncate">Chamado · {openTicket.title}</span>
                              </Link>
                            )}

                            {/* Chip de Lead/Oportunidade ativo */}
                            {hasCrmModule && selectedConv.lead && (isActiveLead || isActiveOportunidade) && (
                              <Link
                                href={`/crm/${isActiveOportunidade ? "oportunidades" : "leads"}?lead=${selectedConv.lead.id}`}
                                title={`Ver no CRM: ${selectedConv.lead.name ?? selectedConv.phone}`}
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border flex items-center gap-1 transition-colors max-w-[180px] ${
                                  isActiveOportunidade
                                    ? "bg-amber-500/15 text-amber-300 border-amber-500/25 hover:bg-amber-500/25"
                                    : "bg-blue-500/15 text-blue-300 border-blue-500/25 hover:bg-blue-500/25"
                                }`}
                              >
                                {isActiveOportunidade
                                  ? <DollarSign className="w-2.5 h-2.5 flex-shrink-0" strokeWidth={2.5} />
                                  : <Target     className="w-2.5 h-2.5 flex-shrink-0" strokeWidth={2.5} />}
                                <span className="truncate">
                                  {isActiveOportunidade ? "Oportunidade" : "Lead"}
                                  {selectedConv.lead.value && isActiveOportunidade ? ` · R$ ${selectedConv.lead.value.toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}` : ""}
                                </span>
                              </Link>
                            )}

                            {/* Atendente */}
                            {assignee ? (
                              <span
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                                  isMine
                                    ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/25"
                                    : "bg-yellow-500/10 text-yellow-300 border-yellow-500/20"
                                }`}
                                title={isMine ? "Você é o responsável" : `Responsável: ${assignee.name}`}
                              >
                                <span className="w-3.5 h-3.5 rounded-full bg-white/10 flex items-center justify-center text-[8px] font-bold">
                                  {assignee.name.charAt(0).toUpperCase()}
                                </span>
                                {isMine ? "Você" : assignee.name}
                              </span>
                            ) : !hasAny ? (
                              <span
                                className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-500 border border-slate-500/20"
                                title="Ninguém pegou esta conversa ainda"
                              >
                                Sem responsável
                              </span>
                            ) : (
                              <span
                                className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-500 border border-slate-500/20"
                                title="Setor sem atendente designado"
                              >
                                Sem atendente
                              </span>
                            )}
                          </div>
                        );
                      })()}

                      {/* Toggle de participantes do grupo — colapsado por padrão.
                          Clicar num participante abre o modal (nomear / marcar /
                          MENCIONAR). Mantém o participantPhone original (JID) pra
                          a menção funcionar com @lid. */}
                      {selectedConv.phone.includes("@g.us") && convMessages.length > 0 && (() => {
                        const unique = new Map<string, NonNullable<ReturnType<typeof resolveParticipant>>>();
                        for (const m of convMessages) {
                          if (m.participantPhone && !unique.has(m.participantPhone)) {
                            const r = resolveParticipant(m.participantPhone, m.participantName);
                            if (r) unique.set(m.participantPhone, r);
                          }
                        }
                        const entries = [...unique.entries()];
                        const ours = entries.filter(([, r]) => r.isOurs);
                        const clients = entries.filter(([, r]) => !r.isOurs);
                        const total = entries.length;
                        if (total === 0) return null;
                        return (
                          <div className="mt-1">
                            <button
                              onClick={() => setShowParticipants(!showParticipants)}
                              className="flex items-center gap-1.5 text-[11px] text-slate-500 hover:text-slate-300 transition-colors"
                            >
                              <Users className="w-3 h-3" strokeWidth={2.5} />
                              <span>{total} participante{total !== 1 ? "s" : ""}</span>
                              <ChevronUp className={`w-3 h-3 transition-transform ${showParticipants ? "" : "rotate-180"}`} />
                            </button>
                            {showParticipants && (
                              <div className="mt-1.5 flex flex-wrap gap-1 max-w-[600px]">
                                {ours.map(([pp, p]) => (
                                  <span key={pp} className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-indigo-500/10 border border-indigo-500/20 ${getInstanceBadgeColor(p.label).split(" ").filter(c => c.startsWith("text-")).join(" ")}`} title={p.rawNorm}>
                                    📤 {p.label}
                                  </span>
                                ))}
                                {clients.map(([pp, p]) => (
                                  <button
                                    key={pp}
                                    onClick={() => handleOpenParticipantEdit(p.rawNorm, pp)}
                                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-white/5 border border-white/10 hover:border-white/20 transition-colors ${getParticipantColor(p.rawNorm)}`}
                                    title={`${p.label} · clique para opções (nomear / mencionar)`}
                                  >
                                    👤 {p.label}
                                    {p.rawNorm && !p.rawNorm.includes("@lid") && (
                                      <span className="opacity-60 ml-1 font-mono">{formatPhone(p.rawNorm)}</span>
                                    )}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>

                {/* Celular: abre/fecha o painel com as ações da conversa. */}
                {isMobile && (
                  <button
                    type="button"
                    onClick={() => setShowHeaderActions((v) => !v)}
                    title="Ações da conversa"
                    aria-label="Ações da conversa"
                    className={`flex-shrink-0 p-1.5 rounded-lg border transition-colors ${
                      showHeaderActions
                        ? "bg-indigo-600 border-indigo-500 text-white"
                        : "bg-[#0f1623] border-[#1e2d45] text-slate-400"
                    }`}
                  >
                    <MoreVertical className="w-5 h-5" strokeWidth={2.5} />
                  </button>
                )}

                {/* Direita: ações contextuais — primário sempre é Finalizar (ação mais comum).
                    Pegar fica como secundário discreto se não for sua.
                    No celular vira painel flutuante (botão ⋮ acima). */}
                {(() => {
                  const conv = selectedConv.conversation;
                  // Sem Conversation (registros legacy) → ainda assim oferece Finalizar via quickResolve
                  if (!conv) {
                    return (
                      <div className={headerActionsCls}>
                        <button
                          onClick={(e) => quickResolve(e as any, selectedConv)}
                          className="px-3 py-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-300 text-xs font-medium hover:bg-emerald-500/25 transition-colors flex items-center gap-1.5"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={2.5} />
                          Finalizar
                        </button>
                      </div>
                    );
                  }
                  const currentStatus: ConvStatus = (convStatusOverride.get(selectedConv.phone) ?? conv.status) as ConvStatus;
                  const assignee = convAssigneeOverride.has(selectedConv.phone)
                    ? convAssigneeOverride.get(selectedConv.phone)
                    : conv.assignee;
                  const isMine = assignee?.id === currentUserId;
                  const isClosed = currentStatus === "CLOSED";

                  return (
                    <div className={headerActionsCls}>
                      {/* Pegar (secundário, só se não for minha e não fechada) */}
                      {!isClosed && !isMine && (
                        <button
                          onClick={() => handleConvAction(conv.id, "take")}
                          disabled={convActionLoading}
                          title="Atribuir esta conversa a mim"
                          className="px-2.5 py-1.5 rounded-lg border border-yellow-500/30 bg-yellow-500/10 text-yellow-300 text-xs font-medium hover:bg-yellow-500/20 transition-colors disabled:opacity-50"
                        >
                          Pegar
                        </button>
                      )}

                      {/* Primário: Finalizar (sempre disponível quando não fechada) ou Reabrir */}
                      <button
                        onClick={() => handleConvAction(conv.id, isClosed ? "reopen" : "close")}
                        disabled={convActionLoading}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 flex items-center gap-1.5 ${
                          isClosed
                            ? "bg-cyan-500/15 text-cyan-300 border-cyan-500/30 hover:bg-cyan-500/25"
                            : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25"
                        }`}
                      >
                        {isClosed ? (
                          <>↩ Reabrir</>
                        ) : (
                          <><CheckCircle2 className="w-3.5 h-3.5" strokeWidth={2.5} /> Finalizar</>
                        )}
                      </button>

                      {/* Encaminhar movido pro menu "+ Ações" — header fica mais
                          limpo, com Pegar e Finalizar apenas. canTransfer
                          ainda controla a visibilidade da opção no menu. */}

                      {/* Toggle do agente de IA autônomo — mostra o estado do
                          bot nesta conversa e permite pausar/reativar. Só
                          aparece quando a conversa tem o campo (individuais). */}
                      {conv.aiMode !== undefined && (
                        <button
                          onClick={toggleAiMode}
                          disabled={convActionLoading}
                          title={
                            (conv.aiMode === "ACTIVE"
                              ? "🤖 IA atendendo esta conversa — clique pra desligar"
                              : conv.aiMode === "PAUSED_HUMAN"
                                ? "IA pausada (humano assumiu) — clique pra ela REASSUMIR: lê a conversa e continua de onde parou"
                                : "IA desligada nesta conversa — clique pra ela REASSUMIR: lê a conversa e continua de onde parou") +
                            (describeAiResult(conv.aiLastResult)
                              ? `\n\nÚltima tentativa${conv.aiLastRunAt ? ` (${new Date(conv.aiLastRunAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })})` : ""}: ${describeAiResult(conv.aiLastResult)!.text}`
                              : "")
                          }
                          className={`px-2 py-1.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 flex items-center gap-1 ${
                            conv.aiMode === "ACTIVE"
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                              : conv.aiMode === "PAUSED_HUMAN"
                                ? "border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                                : "border-slate-600 bg-slate-700/30 text-slate-400 hover:bg-slate-700/50"
                          }`}
                        >
                          {conv.aiMode === "ACTIVE" ? (
                            <Bot className="w-4 h-4 animate-pulse" strokeWidth={2.5} />
                          ) : conv.aiMode === "PAUSED_HUMAN" ? (
                            <span className="flex items-center gap-0.5">
                              <Bot className="w-4 h-4" strokeWidth={2.5} />
                              <Pause className="w-3 h-3" strokeWidth={2.5} />
                            </span>
                          ) : (
                            <BotOff className="w-4 h-4" strokeWidth={2.5} />
                          )}
                        </button>
                      )}

                      {/* Agente quis responder e algo impediu — fica à vista,
                          não escondido num log que some no próximo deploy. */}
                      {(() => {
                        const fu = followUpChip(conv);
                        return fu ? (
                          <span title={fu.title} className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium ${fu.cls}`}>
                            {fu.label}
                          </span>
                        ) : null;
                      })()}

                      {conv.aiMode !== undefined && describeAiResult(conv.aiLastResult)?.warn && (
                        <span
                          className="px-2 py-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-300 text-[11px] font-medium"
                          title="Motivo da última vez que o agente tentou responder nesta conversa"
                        >
                          ⚠️ IA não respondeu: {describeAiResult(conv.aiLastResult)!.text}
                        </span>
                      )}

                      {/* Pedir follow-up — o atendente falou e o contato sumiu. */}
                      {conv.aiMode !== undefined && (
                        <button
                          onClick={toggleFollowUpRequest}
                          disabled={convActionLoading}
                          title={
                            conv.followUpRequestedAt
                              ? "Follow-up pedido — clique pra cancelar"
                              : "Pedir follow-up — o agente cobra este contato quando a etapa vencer; se ele responder, para sozinho"
                          }
                          className={`px-2 py-1.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 flex items-center gap-0.5 ${
                            conv.followUpRequestedAt
                              ? "border-sky-500/40 bg-sky-500/20 text-sky-200 hover:bg-sky-500/30"
                              : "border-slate-600 bg-slate-700/30 text-slate-400 hover:bg-slate-700/50"
                          }`}
                        >
                          <RefreshCw className="w-4 h-4" strokeWidth={2.5} />
                        </button>
                      )}

                      {/* Concluir atendimento de IA — zera o contexto do agente:
                          a próxima mensagem do contato começa um ciclo novo. */}
                      {conv.aiMode !== undefined && (
                        <button
                          onClick={concludeAi}
                          disabled={convActionLoading}
                          title="Concluir atendimento da IA — zera o contexto (a próxima mensagem do contato começa um atendimento novo, do zero) e rearma o bot"
                          className="px-2 py-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 text-xs font-medium hover:bg-cyan-500/20 transition-colors disabled:opacity-50 flex items-center gap-0.5"
                        >
                          <Bot className="w-4 h-4" strokeWidth={2.5} />
                          <CheckCheck className="w-3 h-3" strokeWidth={2.5} />
                        </button>
                      )}

                      {/* Toggle de gamificação — admin marca grupos internos
                          pra não gerar pontos. Visível apenas pra admin. */}
                      {canManageGamification && (
                        <button
                          onClick={toggleGamification}
                          disabled={convActionLoading}
                          title={
                            conv.excludeFromGamification
                              ? "Conversa NÃO gera pontos — clique pra reativar gamificação"
                              : "Conversa gera pontos — clique pra desligar (use em grupos internos)"
                          }
                          className={`px-2 py-1.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 flex items-center gap-1 ${
                            conv.excludeFromGamification
                              ? "border-slate-600 bg-slate-700/30 text-slate-400 hover:bg-slate-700/50"
                              : "border-yellow-500/30 bg-yellow-500/10 text-yellow-300 hover:bg-yellow-500/20"
                          }`}
                        >
                          {conv.excludeFromGamification
                            ? <Ban className="w-3.5 h-3.5" strokeWidth={2.5} />
                            : <Trophy className="w-3.5 h-3.5" strokeWidth={2.5} />
                          }
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>


              {/* Painel IA */}
              {showAiPanel && (
                <div className="px-5 py-4 border-b border-[#1e2d45] bg-emerald-500/5 flex-shrink-0">
                  <div className="flex items-center justify-between mb-3">
                    <p className="text-emerald-300 text-xs font-semibold">🤖 Assistente IA — últimas 24h</p>
                    <button onClick={() => setShowAiPanel(false)} className="text-slate-600 hover:text-slate-300 text-xs">✕</button>
                  </div>

                  {/* Botões de ação */}
                  <div className="flex gap-2 mb-3 flex-wrap">
                    <button
                      onClick={handleAiSummarize}
                      disabled={aiLoadingSummary || aiLoadingReply}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 text-xs font-medium hover:bg-emerald-600/30 disabled:opacity-50 transition-colors"
                    >
                      {aiLoadingSummary ? "Resumindo..." : "📋 Resumir conversa"}
                    </button>
                    <button
                      onClick={handleAiSuggestReply}
                      disabled={aiLoadingReply || aiLoadingSummary}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600/20 border border-indigo-500/30 text-indigo-300 text-xs font-medium hover:bg-indigo-600/30 disabled:opacity-50 transition-colors"
                    >
                      {aiLoadingReply ? "Gerando..." : "💡 Sugerir resposta"}
                    </button>
                    <button
                      onClick={handleAiQualify}
                      disabled={aiLoadingQualify || aiLoadingSummary || aiLoadingReply}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600/20 border border-amber-500/30 text-amber-300 text-xs font-medium hover:bg-amber-600/30 disabled:opacity-50 transition-colors"
                    >
                      {aiLoadingQualify ? "Qualificando..." : "🎯 Qualificar lead"}
                    </button>
                  </div>

                  {/* Resultado: Resumo */}
                  {aiSummary && (
                    <div className="mb-3">
                      <p className="text-slate-500 text-[10px] font-semibold uppercase tracking-wide mb-1.5">Resumo</p>
                      <div className="bg-[#0f1623] border border-[#1e2d45] rounded-lg p-3 text-slate-300 text-xs leading-relaxed whitespace-pre-wrap">
                        {aiSummary}
                      </div>
                      {aiIntent && (
                        <p className="text-slate-600 text-[10px] mt-1.5">
                          💡 Intenção: <span className="text-emerald-400 font-medium">{aiIntent}</span>
                        </p>
                      )}
                      {/* Ações rápidas baseadas no resumo */}
                      <div className="flex gap-1.5 mt-2 flex-wrap">
                        <button
                          onClick={() => { setShowConvertForm(true); setShowAiPanel(false); }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-500/15 border border-blue-500/20 text-blue-300 text-[10px] font-medium hover:bg-blue-500/25 transition-colors"
                        >
                          🎯 Criar Lead
                        </button>
                        <button
                          onClick={() => { setShowOportunidadeForm(true); setShowAiPanel(false); }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/20 text-amber-300 text-[10px] font-medium hover:bg-amber-500/25 transition-colors"
                        >
                          💰 Criar Oportunidade
                        </button>
                        <button
                          onClick={() => {
                            setTicketForm((prev) => ({ ...prev, description: aiSummary ?? "" }));
                            setShowTicketForm(true);
                            setShowAiPanel(false);
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-orange-500/15 border border-orange-500/20 text-orange-300 text-[10px] font-medium hover:bg-orange-500/25 transition-colors"
                        >
                          🎫 Abrir Chamado
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Resultado: Sugestão de resposta */}
                  {aiSuggestedReply && (
                    <div>
                      <p className="text-slate-500 text-[10px] font-semibold uppercase tracking-wide mb-1.5">Sugestão de resposta</p>
                      <div className="bg-[#0f1623] border border-indigo-500/30 rounded-lg p-3 text-slate-200 text-xs leading-relaxed whitespace-pre-wrap">
                        {aiSuggestedReply}
                      </div>
                      <button
                        onClick={() => {
                          setReplyText(aiSuggestedReply);
                          setShowAiPanel(false);
                          setTimeout(() => replyTextareaRef.current?.focus(), 100);
                        }}
                        className="mt-2 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600/20 border border-indigo-500/30 text-indigo-300 text-xs font-medium hover:bg-indigo-600/30 transition-colors"
                      >
                        ✏️ Usar como resposta
                      </button>
                    </div>
                  )}

                  {/* Resultado: Qualificação do lead */}
                  {aiQualifyError && (
                    <div className="mt-3 text-amber-300 text-xs bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">{aiQualifyError}</div>
                  )}
                  {aiQualify && (
                    <div className="mt-3">
                      <p className="text-slate-500 text-[10px] font-semibold uppercase tracking-wide mb-1.5">
                        Qualificação {aiQualify.leadUpdated ? <span className="text-emerald-400 normal-case">· ✓ Lead atualizado</span> : (!aiQualify.hasLead ? <span className="text-amber-400 normal-case">· sem lead vinculado</span> : null)}
                      </p>
                      <div className="bg-[#0f1623] border border-amber-500/20 rounded-lg p-3 space-y-1.5 text-xs">
                        {aiQualify.data.resumo && (
                          <p className="text-slate-200 leading-relaxed">{aiQualify.data.resumo}</p>
                        )}
                        <div className="grid grid-cols-1 gap-1 pt-1">
                          {aiQualify.data.nome && <p className="text-slate-400"><span className="text-slate-600">Nome:</span> {aiQualify.data.nome}</p>}
                          {aiQualify.data.servicoInteresse && <p className="text-slate-400"><span className="text-slate-600">Interesse:</span> {aiQualify.data.servicoInteresse}</p>}
                          {aiQualify.data.objetivo && <p className="text-slate-400"><span className="text-slate-600">Objetivo:</span> {aiQualify.data.objetivo}</p>}
                          {aiQualify.data.observacoes && <p className="text-slate-400"><span className="text-slate-600">Obs.:</span> {aiQualify.data.observacoes}</p>}
                          {aiQualify.data.proximoPasso && (
                            <p className="text-amber-300 font-medium pt-0.5">→ {aiQualify.data.proximoPasso}</p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Sugestão de cliente (conversa sem cliente) */}
              {!selectedConv.companyContact?.company && clientSuggestion?.phone === selectedConv.phone && (
                <div className="px-5 py-2.5 border-b border-[#1e2d45] bg-amber-500/5 flex-shrink-0 flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-amber-300 text-xs">
                      🏢 Cliente indefinido — parece ser <span className="font-semibold">{clientSuggestion.clientName}</span>
                    </p>
                    <p className="text-slate-500 text-[10px] truncate">Por quê: {clientSuggestion.reasons.join(" · ")}</p>
                  </div>
                  <button
                    onClick={acceptClientSuggestion}
                    disabled={acceptingSuggestion}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50 flex-shrink-0"
                  >
                    {acceptingSuggestion ? "Ligando..." : "Aceitar"}
                  </button>
                  <button
                    onClick={() => {
                      if (selectedConv.phone.includes("@g.us")) { setShowGroupCompany(true); setGroupCompanySearch(""); setGroupCompanyResults([]); setAssignGroupError(null); }
                      else { setShowAddCompany(true); setAddContactForm({ companyId: "", companyName: "", contactName: "", role: "CONTACT" }); setCompanySearch(""); setCompanyResults([]); }
                    }}
                    className="px-2 py-1.5 rounded-lg text-slate-400 hover:text-white text-xs flex-shrink-0"
                  >
                    Outro cliente
                  </button>
                  <button onClick={() => setClientSuggestion(null)} className="text-slate-600 hover:text-slate-300 text-xs flex-shrink-0" title="Dispensar">✕</button>
                </div>
              )}

              {/* Painel: Atribuir grupo a empresa */}
              {showGroupCompany && selectedConv.phone.includes("@g.us") && (
                <div className="px-5 py-4 border-b border-[#1e2d45] bg-indigo-500/5 flex-shrink-0">
                  <div className="flex items-center justify-between mb-3">
                    <p className="text-indigo-300 text-xs font-semibold">
                      🏢 {selectedConv.companyContact?.company ? `Cliente atual: ${selectedConv.companyContact.company.name}` : "Atribuir grupo a um cliente"}
                    </p>
                    <button onClick={() => { setShowGroupCompany(false); setGroupCompanySearch(""); setGroupCompanyResults([]); setAssignGroupError(null); }} className="text-slate-600 hover:text-slate-300 text-xs">✕</button>
                  </div>

                  {/* Campo de busca */}
                  <div className="flex gap-2 mb-2">
                    <input
                      autoFocus
                      type="text"
                      value={groupCompanySearch}
                      onChange={(e) => {
                        setGroupCompanySearch(e.target.value);
                        setAssignGroupError(null);
                        if (e.target.value.length >= 1) searchGroupCompanies(e.target.value);
                        else setGroupCompanyResults([]);
                      }}
                      placeholder="Digite o nome da empresa..."
                      className="flex-1 bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                    />
                    {searchingGroupCompany && <span className="text-slate-500 text-xs self-center px-1">...</span>}
                  </div>

                  {/* Resultados */}
                  {groupCompanyResults.length > 0 && (
                    <div className="space-y-1 mb-2">
                      {groupCompanyResults.map((c) => (
                        <button
                          key={c.id}
                          onClick={() => handleAssignGroupCompany(c.id)}
                          disabled={assigningGroupCompany || creatingGroupCompany}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-[#0f1623] border border-[#1e2d45] hover:border-indigo-500/60 text-left transition-colors disabled:opacity-50"
                        >
                          <div>
                            <div className="text-white text-xs font-medium">{c.name}</div>
                            {c.segment && <div className="text-slate-500 text-[10px]">{c.segment}</div>}
                          </div>
                          <span className="text-indigo-400 text-xs flex-shrink-0 ml-2">
                            {assigningGroupCompany ? "..." : "Selecionar →"}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Nenhum resultado → oferecer criar */}
                  {groupCompanySearch.trim().length >= 1 && groupCompanyResults.length === 0 && !searchingGroupCompany && (
                    <div className="mt-1 p-3 rounded-lg bg-[#0f1623] border border-dashed border-[#1e2d45]">
                      <p className="text-slate-500 text-xs mb-2">
                        Nenhuma empresa encontrada para <span className="text-white">"{groupCompanySearch}"</span>
                      </p>
                      <button
                        onClick={() => handleCreateAndAssignCompany(groupCompanySearch)}
                        disabled={creatingGroupCompany || assigningGroupCompany}
                        className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-50 transition-colors"
                      >
                        {creatingGroupCompany ? "Criando..." : `➕ Criar empresa "${groupCompanySearch}"`}
                      </button>
                    </div>
                  )}

                  {/* Erro */}
                  {assignGroupError && (
                    <p className="text-red-400 text-xs mt-2">{assignGroupError}</p>
                  )}
                </div>
              )}

              {/* Painel: Adicionar como contato de empresa */}
              {showAddCompany && (
                <div className="px-5 py-4 border-b border-[#1e2d45] bg-amber-500/5 flex-shrink-0">
                  <p className="text-amber-400 text-xs font-semibold mb-3">
                    {selectedConv.companyContact?.company
                      ? `🏢 Mudar cliente (atual: ${selectedConv.companyContact.company.name})`
                      : "⭐ Vincular como cliente de uma empresa"}
                  </p>

                  {!addContactForm.companyId ? (
                    /* Passo 1: buscar empresa */
                    <div className="space-y-2">
                      <div className="flex gap-2">
                        <input
                          autoFocus
                          type="text"
                          value={companySearch}
                          onChange={(e) => { setCompanySearch(e.target.value); if (e.target.value.length >= 1) searchCompanies(e.target.value); }}
                          placeholder="Buscar empresa pelo nome..."
                          className="flex-1 bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                        />
                        {searchingCompany && <span className="text-slate-500 text-xs self-center">...</span>}
                      </div>
                      {companyResults.length > 0 && (
                        <div className="space-y-1 max-h-40 overflow-y-auto">
                          {companyResults.map((co) => (
                            <button
                              key={co.id}
                              onClick={() => setAddContactForm({ ...addContactForm, companyId: co.id, companyName: co.name })}
                              className="w-full text-left flex items-center gap-2 bg-[#0f1623] border border-[#1e2d45] hover:border-amber-500/40 rounded-lg px-3 py-2 transition-colors"
                            >
                              <span className="text-lg">🏢</span>
                              <div>
                                <div className="text-white text-xs font-semibold">{co.name}</div>
                                {co.segment && <div className="text-slate-500 text-[10px]">{co.segment}</div>}
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                      {companySearch.trim().length >= 1 && !searchingCompany && companyResults.length === 0 && (
                        <div className="space-y-1">
                          <p className="text-slate-600 text-xs">
                            Nenhuma empresa encontrada para <span className="text-white">"{companySearch}"</span>.
                          </p>
                          <button
                            type="button"
                            onClick={() => handleCreateCompanyForContact(companySearch)}
                            disabled={creatingContactCompany}
                            className="w-full text-left flex items-center gap-2 bg-amber-500/10 border border-amber-500/30 hover:border-amber-400/60 rounded-lg px-3 py-2 transition-colors disabled:opacity-50"
                          >
                            <span className="text-lg">➕</span>
                            <span className="text-amber-300 text-xs font-semibold">
                              {creatingContactCompany ? "Criando..." : `Criar empresa "${companySearch}"`}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Passo 2: configurar contato */
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                        <span className="text-base">🏢</span>
                        <span className="text-amber-300 text-sm font-semibold flex-1">{addContactForm.companyName}</span>
                        <button onClick={() => setAddContactForm({ ...addContactForm, companyId: "", companyName: "" })} className="text-slate-500 hover:text-white text-xs">✕</button>
                      </div>
                      <div className="flex gap-3">
                        <div className="flex-1">
                          <label className="block text-slate-500 text-[10px] uppercase tracking-wide mb-1">Nome do contato</label>
                          <input
                            type="text"
                            value={addContactForm.contactName}
                            onChange={(e) => setAddContactForm({ ...addContactForm, contactName: e.target.value })}
                            placeholder={selectedConv.lead?.name ?? selectedConv.phone}
                            className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                          />
                        </div>
                        <div>
                          <label className="block text-slate-500 text-[10px] uppercase tracking-wide mb-1">Papel</label>
                          <select
                            value={addContactForm.role}
                            onChange={(e) => setAddContactForm({ ...addContactForm, role: e.target.value })}
                            className="bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-slate-300 focus:outline-none focus:border-amber-500"
                          >
                            <option value="CONTACT">👤 Contato</option>
                            <option value="DECISION_MAKER">🎯 Decisor</option>
                            <option value="TECHNICAL">🔧 Técnico</option>
                            <option value="FINANCIAL">💰 Financeiro</option>
                          </select>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={handleAddAsContact}
                          disabled={savingContact}
                          className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50"
                        >
                          {savingContact ? "Salvando..." : (selectedConv.companyContact?.company ? "🏢 Confirmar mudança" : "⭐ Confirmar como cliente")}
                        </button>
                        <button onClick={() => setShowAddCompany(false)} className="px-3 py-1.5 rounded-lg bg-white/5 text-slate-400 text-xs hover:text-white">
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Painel: Vincular Prospect */}
              {showLinkProspect && !selectedConv.lead && (
                <div className="px-5 py-3.5 border-b border-[#1e2d45] bg-violet-500/5 flex-shrink-0">
                  <p className="text-violet-400 text-xs font-semibold mb-3">🔎 Vincular a um Prospect existente</p>
                  <div className="flex gap-2 mb-3">
                    <input
                      autoFocus
                      type="text"
                      value={prospectSearch}
                      onChange={(e) => setProspectSearch(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && searchProspects(prospectSearch)}
                      placeholder="Buscar por nome ou telefone..."
                      className="flex-1 bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-violet-500"
                    />
                    <button
                      onClick={() => searchProspects(prospectSearch)}
                      disabled={searchingProspect}
                      className="px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-medium hover:bg-violet-500 disabled:opacity-50"
                    >
                      {searchingProspect ? "..." : "Buscar"}
                    </button>
                  </div>
                  {prospectResults.length > 0 && (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {prospectResults.map((p) => (
                        <div key={p.id} className="flex items-center justify-between bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2">
                          <div>
                            <div className="text-white text-xs font-semibold">{p.name ?? "Sem nome"}</div>
                            <div className="text-slate-500 text-[10px]">{p.phone} {p.pipelineStage ? `· ${p.pipelineStage}` : ""}</div>
                          </div>
                          <button
                            onClick={() => handleLinkProspect(p.id)}
                            disabled={linkingProspect}
                            className="px-3 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium disabled:opacity-50 transition-colors"
                          >
                            {linkingProspect ? "..." : "Vincular"}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {prospectSearch && !searchingProspect && prospectResults.length === 0 && (
                    <p className="text-slate-600 text-xs text-center py-2">Nenhum prospect encontrado. Tente outro termo.</p>
                  )}
                  <p className="text-slate-600 text-[10px] mt-2">
                    Ao vincular, o telefone da conversa será associado ao prospect e as mensagens ficarão vinculadas.
                  </p>
                </div>
              )}

              {/* Form: Criar Lead. Gate igual ao do botão no menu + Ações
                  (sem lead ATIVO) — antes era !selectedConv.lead, então um
                  lead em estado final/perdido ou com pipeline=null fazia o
                  menu oferecer "Criar Lead" mas o form não renderizava. */}
              {showConvertForm && !isActiveLead && !isActiveOportunidade && (
                <div className="px-5 py-3.5 border-b border-[#1e2d45] bg-indigo-500/5 flex-shrink-0">
                  <p className="text-indigo-400 text-xs font-semibold mb-3">🎯 Converter em Lead</p>
                  <form onSubmit={handleConvertLead} className="flex flex-wrap gap-3 items-end">
                    <div>
                      <label className="block text-slate-400 text-[10px] uppercase tracking-wide mb-1">Nome</label>
                      <input
                        type="text"
                        value={convertForm.name}
                        onChange={(e) => setConvertForm({ ...convertForm, name: e.target.value })}
                        placeholder="Nome (opcional)"
                        className="bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 text-[10px] uppercase tracking-wide mb-1">Status</label>
                      <select
                        value={convertForm.status}
                        onChange={(e) => setConvertForm({ ...convertForm, status: e.target.value })}
                        className="bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-slate-300 focus:outline-none focus:border-indigo-500"
                      >
                        <option value="NEW">Novo</option>
                        <option value="CONTACTED">Em Contato</option>
                        <option value="PROPOSAL">Proposta</option>
                        <option value="CLOSED">Fechado</option>
                      </select>
                    </div>
                    {campaigns.length > 0 && (
                      <div>
                        <label className="block text-slate-400 text-[10px] uppercase tracking-wide mb-1">Campanha</label>
                        <select
                          value={convertForm.campaignId}
                          onChange={(e) => setConvertForm({ ...convertForm, campaignId: e.target.value })}
                          className="bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-slate-300 focus:outline-none focus:border-indigo-500"
                        >
                          <option value="">Sem campanha</option>
                          {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <button type="submit" disabled={converting} className="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-500 disabled:opacity-50 transition-colors">
                        {converting ? "Convertendo..." : "Confirmar"}
                      </button>
                      <button type="button" onClick={() => setShowConvertForm(false)} className="px-3 py-1.5 rounded-lg bg-[#0f1623] border border-[#1e2d45] text-slate-400 text-sm hover:text-white transition-colors">
                        Cancelar
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* Form: Abrir Chamado */}
              {/* Modal: Abrir Chamado — era um bloco inline espremido no topo da
                  conversa; virou modal pra caber descrição multilinha + sugestão da IA. */}
              {showTicketForm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center">
                  <div className="absolute inset-0 bg-black/70" onClick={() => setShowTicketForm(false)} />
                  <div className="relative bg-[#0c1220] border border-[#1e2d45] rounded-2xl w-full max-w-xl mx-4 shadow-2xl max-h-[88vh] flex flex-col">
                    <div className="px-5 py-4 border-b border-[#1e2d45] flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Ticket className="w-4 h-4 text-orange-400" strokeWidth={2.5} />
                        <span className="text-sm font-semibold text-white">Abrir chamado de suporte</span>
                      </div>
                      <button onClick={() => setShowTicketForm(false)} className="text-slate-500 hover:text-white text-lg leading-none">×</button>
                    </div>

                    <div className="px-5 py-4 overflow-y-auto space-y-3">
                      {/* O que já vai preenchido: cliente da conversa + quem abre */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {selectedConv.companyContact?.company?.name ? (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-300">
                            🏢 Cliente: {selectedConv.companyContact.company.name}
                          </span>
                        ) : (
                          <span
                            className="text-[10px] px-2 py-0.5 rounded-full bg-white/5 border border-[#1e2d45] text-slate-500"
                            title={selectedConv.phone.includes("@g.us")
                              ? "Este grupo não está atribuído a uma empresa. Use +Ações → Atribuir empresa."
                              : "Este contato não está vinculado a uma empresa cliente."}
                          >
                            🏢 Sem cliente vinculado
                          </span>
                        )}
                        {userName && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/10 border border-indigo-500/25 text-indigo-300">
                            👤 Responsável: {userName.split(" ")[0]}
                          </span>
                        )}
                      </div>

                      {/* Sugestão da IA a partir da conversa */}
                      <button
                        type="button"
                        onClick={handleSuggestTicket}
                        disabled={suggestingTicket}
                        className="w-full flex items-center justify-center gap-2 py-2 rounded-lg border border-violet-500/30 bg-violet-500/10 text-violet-200 text-xs font-medium hover:bg-violet-500/20 disabled:opacity-50 transition-colors"
                        title="A IA lê a conversa e sugere assunto e descrição — você revisa antes de abrir."
                      >
                        <Sparkles className="w-3.5 h-3.5" strokeWidth={2.5} />
                        {suggestingTicket ? "Lendo a conversa…" : "Preencher com IA a partir da conversa"}
                      </button>
                      {suggestError && <p className="text-amber-400 text-[11px]">{suggestError}</p>}

                      <div>
                        <label className="block text-slate-400 text-[10px] uppercase tracking-wide mb-1">Assunto</label>
                        <input
                          type="text"
                          value={ticketForm.title}
                          onChange={(e) => setTicketForm({ ...ticketForm, title: e.target.value })}
                          placeholder={`Suporte — ${selectedConv.lead?.name ?? selectedConv.phone}`}
                          className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-orange-500"
                        />
                      </div>

                      <div>
                        <label className="block text-slate-400 text-[10px] uppercase tracking-wide mb-1">
                          Descrição <span className="text-slate-600 normal-case">(Enter quebra linha)</span>
                        </label>
                        <textarea
                          value={ticketForm.description}
                          onChange={(e) => setTicketForm({ ...ticketForm, description: e.target.value })}
                          placeholder={`Contato via WhatsApp: ${selectedConv.phone}`}
                          rows={8}
                          className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-orange-500 resize-y overflow-y-auto leading-relaxed"
                          style={{ minHeight: "160px", maxHeight: "40vh" }}
                        />
                      </div>

                      {ticketClientId && (loadingTicketProjetos || ticketProjetos.length > 0) && (
                        <div>
                          <label className="block text-slate-400 text-[10px] uppercase tracking-wide mb-1">📁 Projeto</label>
                          <select
                            value={ticketProjetoId}
                            onChange={(e) => pickTicketProjeto(e.target.value)}
                            disabled={loadingTicketProjetos}
                            className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-orange-500 disabled:opacity-50"
                          >
                            <option value="">{loadingTicketProjetos ? "Carregando projetos…" : "— Sem projeto —"}</option>
                            {ticketProjetos.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}{p.service?.name && p.service.name !== p.name ? ` · ${p.service.name}` : ""}
                              </option>
                            ))}
                          </select>
                          {ticketProjetoId && ticketEtapas.length > 0 && (
                            <select
                              value={ticketEtapaId}
                              onChange={(e) => setTicketEtapaId(e.target.value)}
                              className="mt-2 w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-orange-500"
                            >
                              <option value="">— Sem etapa —</option>
                              {ticketEtapas.map((et) => (
                                <option key={et.id} value={et.id}>
                                  {et.name || et.service?.name || `Etapa ${et.order + 1}`}
                                </option>
                              ))}
                            </select>
                          )}
                          <p className="text-[10px] text-slate-600 mt-1">
                            Se o projeto tiver ClickUp, a tarefa do chamado é criada na lista do projeto{ticketEtapaId ? ", como subtarefa da etapa" : ""}.
                          </p>
                        </div>
                      )}

                      {/* Cliente acompanha? (link público) + avisar agora no WhatsApp */}
                      <div className="flex flex-wrap items-center gap-4 pt-1">
                        <label className="flex items-center gap-1.5 cursor-pointer select-none" title="Gera um link sem login onde o cliente vê o status e as atualizações do chamado.">
                          <input
                            type="checkbox"
                            checked={ticketShare}
                            onChange={(e) => setTicketShare(e.target.checked)}
                            className="w-3.5 h-3.5 rounded accent-orange-500"
                          />
                          <span className={`text-[11px] ${ticketShare ? "text-orange-300" : "text-slate-500"}`}>
                            🔗 Cliente pode acompanhar (link)
                          </span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer select-none" title="Manda uma mensagem agora nesta conversa avisando da abertura.">
                          <input
                            type="checkbox"
                            checked={ticketNotify}
                            onChange={(e) => setTicketNotify(e.target.checked)}
                            className="w-3.5 h-3.5 rounded accent-orange-500"
                          />
                          <span className={`text-[11px] ${ticketNotify ? "text-orange-300" : "text-slate-500"}`}>
                            💬 Avisar no WhatsApp agora
                          </span>
                        </label>
                      </div>

                      {ticketError && <p className="text-red-400 text-xs">{ticketError}</p>}
                    </div>

                    <div className="px-5 py-3 border-t border-[#1e2d45] flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowTicketForm(false)}
                        className="px-3 py-1.5 rounded-lg text-xs text-slate-400 hover:text-white transition-colors"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={handleCreateTicket}
                        disabled={convertingTicket}
                        className="px-4 py-1.5 rounded-lg bg-orange-600 text-white text-xs font-semibold hover:bg-orange-500 disabled:opacity-50 transition-colors"
                      >
                        {convertingTicket ? "Criando..." : "Criar chamado"}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Form: Criar Oportunidade */}
              {showOportunidadeForm && (
                <div className="px-5 py-3.5 border-b border-[#1e2d45] bg-amber-500/5 flex-shrink-0">
                  <p className="text-amber-400 text-xs font-semibold mb-3">💰 Criar Oportunidade</p>
                  <form onSubmit={handleCreateOportunidade} className="flex flex-wrap gap-3 items-end">
                    <div>
                      <label className="block text-slate-400 text-[10px] uppercase tracking-wide mb-1">Nome</label>
                      <input
                        type="text"
                        value={oportunidadeForm.name}
                        onChange={(e) => setOportunidadeForm({ ...oportunidadeForm, name: e.target.value })}
                        placeholder={selectedConv.lead?.name ?? "Nome (opcional)"}
                        className="bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 text-[10px] uppercase tracking-wide mb-1">Valor (R$)</label>
                      <input
                        type="text"
                        value={oportunidadeForm.value}
                        onChange={(e) => setOportunidadeForm({ ...oportunidadeForm, value: e.target.value })}
                        placeholder="Opcional"
                        className="bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-amber-500 w-28"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button type="submit" disabled={convertingOportunidade} className="px-4 py-1.5 rounded-lg bg-amber-600 text-white text-sm font-medium hover:bg-amber-500 disabled:opacity-50 transition-colors">
                        {convertingOportunidade ? "Criando..." : "💰 Criar Oportunidade"}
                      </button>
                      <button type="button" onClick={() => setShowOportunidadeForm(false)} className="px-3 py-1.5 rounded-lg bg-[#0f1623] border border-[#1e2d45] text-slate-400 text-sm hover:text-white transition-colors">
                        Cancelar
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* Painel: Mesclar contatos */}
              {showMergePanel && (
                <div className="px-5 py-3.5 border-b border-[#1e2d45] bg-cyan-500/5 flex-shrink-0">
                  <p className="text-cyan-400 text-xs font-semibold mb-1">🔗 Mesclar com contato duplicado</p>
                  <p className="text-slate-500 text-[10px] mb-3">
                    Busque a conversa duplicada. Todas as mensagens serão unificadas neste contato ({selectedConv.phone}) e o duplicado será removido.
                  </p>
                  <div className="flex gap-2 mb-3">
                    <input
                      autoFocus
                      type="text"
                      value={mergeSearch}
                      onChange={(e) => { setMergeSearch(e.target.value); searchMergeTargets(e.target.value); }}
                      placeholder="Buscar por nome ou telefone..."
                      className="flex-1 bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                  {mergeResults.length > 0 && (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {mergeResults.map((r) => (
                        <div key={r.phone} className="flex items-center justify-between bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2">
                          <div>
                            <div className="text-white text-xs font-semibold">{r.name ?? "Sem nome"}</div>
                            <div className="text-slate-500 text-[10px] font-mono">{r.phone}</div>
                          </div>
                          <button
                            onClick={() => handleMerge(r.phone)}
                            disabled={mergingContacts}
                            className="px-3 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium disabled:opacity-50 transition-colors"
                          >
                            {mergingContacts ? "..." : "Mesclar"}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {mergeSearch && mergeResults.length === 0 && (
                    <p className="text-slate-600 text-xs text-center py-2">Nenhum contato encontrado.</p>
                  )}
                </div>
              )}

              {/* Messages */}
              {/* Botão flutuante: rolar para o final */}
              {showScrollBtn && (
                <div className="absolute bottom-[80px] right-6 z-20">
                  <button
                    onClick={() => scrollToBottom(true)}
                    className="w-9 h-9 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg flex items-center justify-center text-base transition-colors"
                    title="Ir para o final"
                  >
                    ↓
                  </button>
                </div>
              )}

              <div ref={messagesContainerRef} onScroll={handleMessagesScroll} className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
                {/* Indicador de carregamento de mensagens antigas (topo) */}
                {loadingOlderMessages && (
                  <div className="flex items-center justify-center py-2 text-slate-500 text-xs gap-2">
                    <div className="w-3 h-3 border-2 border-slate-600 border-t-indigo-400 rounded-full animate-spin" />
                    Carregando mensagens anteriores...
                  </div>
                )}
                {!loadingOlderMessages && hasMoreMessages && convMessages.length > 0 && (
                  <div className="flex items-center justify-center py-1">
                    <button
                      onClick={loadOlderMessages}
                      className="text-[11px] text-slate-500 hover:text-indigo-400 transition-colors"
                    >
                      Carregar mensagens anteriores
                    </button>
                  </div>
                )}
                {loadingMsgs ? (
                  <div className="flex items-center justify-center py-10 text-slate-500 text-sm">Carregando...</div>
                ) : convMessages.length === 0 && parsedNotes.length === 0 ? (
                  <div className="flex items-center justify-center py-10 text-slate-500 text-sm">Nenhuma mensagem.</div>
                ) : (
                  (() => {
                    let lastDateKey = "";
                    return timelineItems.map((item, itemIdx) => {
                    // Render internal note as centered bubble (Chatwoot-style).
                    // Cor varia pelo tipo:
                    //   STANDARD  → âmbar (anotação manual)
                    //   SCHEDULED → roxo  (auto-gerada ao agendar retorno)
                    if (item.kind === "note") {
                      const noteDate = item.date;
                      const noteDateKey = noteDate ? noteDate.toDateString() : "";
                      const showNoteDivider = noteDate ? noteDateKey !== lastDateKey : false;
                      if (noteDate) lastDateKey = noteDateKey;
                      // Cor/ícone por tipo. Mantém STANDARD (amarelo) e
                      // SCHEDULED (roxo) como antes e adiciona ticket/opp/lead.
                      const NOTE_STYLES: Record<NoteType, {
                        bubble: string; icon: string; label: string; text: string; date: string;
                        title: string; Icon: LucideIcon;
                      }> = {
                        STANDARD: {
                          bubble: "bg-amber-500/10 border-amber-500/30 text-amber-100",
                          icon:   "text-amber-400",
                          label:  "text-amber-300/80",
                          text:   "text-amber-50/95",
                          date:   "text-amber-300/60",
                          title:  "Nota interna",
                          Icon:   StickyNote,
                        },
                        SCHEDULED: {
                          bubble: "bg-purple-500/10 border-purple-500/30 text-purple-50",
                          icon:   "text-purple-400",
                          label:  "text-purple-300/80",
                          text:   "text-purple-50/95",
                          date:   "text-purple-300/60",
                          title:  "Agendamento",
                          Icon:   Calendar,
                        },
                        TICKET_OPENED: {
                          bubble: "bg-orange-500/10 border-orange-500/30",
                          icon:   "text-orange-400",
                          label:  "text-orange-300/80",
                          text:   "text-orange-50/95",
                          date:   "text-orange-300/60",
                          title:  "Chamado aberto",
                          Icon:   Ticket,
                        },
                        TICKET_CLOSED: {
                          bubble: "bg-emerald-500/10 border-emerald-500/30",
                          icon:   "text-emerald-400",
                          label:  "text-emerald-300/80",
                          text:   "text-emerald-50/95",
                          date:   "text-emerald-300/60",
                          title:  "Chamado finalizado",
                          Icon:   CheckCircle2,
                        },
                        OPP_CREATED: {
                          bubble: "bg-amber-500/10 border-amber-500/30",
                          icon:   "text-amber-400",
                          label:  "text-amber-300/80",
                          text:   "text-amber-50/95",
                          date:   "text-amber-300/60",
                          title:  "Oportunidade",
                          Icon:   DollarSign,
                        },
                        OPP_WON: {
                          bubble: "bg-emerald-500/10 border-emerald-500/40",
                          icon:   "text-emerald-300",
                          label:  "text-emerald-300/90",
                          text:   "text-emerald-50",
                          date:   "text-emerald-300/60",
                          title:  "Oportunidade ganha",
                          Icon:   Trophy,
                        },
                        OPP_LOST: {
                          bubble: "bg-red-500/10 border-red-500/30",
                          icon:   "text-red-400",
                          label:  "text-red-300/80",
                          text:   "text-red-50/95",
                          date:   "text-red-300/60",
                          title:  "Oportunidade perdida",
                          Icon:   XCircle,
                        },
                        LEAD_CREATED: {
                          bubble: "bg-blue-500/10 border-blue-500/30",
                          icon:   "text-blue-400",
                          label:  "text-blue-300/80",
                          text:   "text-blue-50/95",
                          date:   "text-blue-300/60",
                          title:  "Lead criado",
                          Icon:   Target,
                        },
                        LEAD_MOVED: {
                          bubble: "bg-cyan-500/10 border-cyan-500/30",
                          icon:   "text-cyan-400",
                          label:  "text-cyan-300/80",
                          text:   "text-cyan-50/95",
                          date:   "text-cyan-300/60",
                          title:  "Lead movido",
                          Icon:   ArrowRight,
                        },
                      };
                      const noteStyle = NOTE_STYLES[item.noteType];
                      // Remove o emoji do início (o ícone visual já indica o tipo).
                      const displayText = item.text.replace(/^(📅|🎫|✅|💰|🏆|❌|🎯|➡️)\s*/, "");
                      // Link pro recurso, se houver meta
                      const eventHref = item.meta.ticketId
                        ? `/chamados/${item.meta.ticketId}`
                        : item.meta.leadId
                        ? `/crm/${(item.noteType === "OPP_CREATED" || item.noteType === "OPP_WON" || item.noteType === "OPP_LOST") ? "oportunidades" : "leads"}?lead=${item.meta.leadId}`
                        : null;
                      return (
                        <div key={`note-${itemIdx}`}>
                          {showNoteDivider && noteDate && (
                            <div className="flex items-center gap-3 my-3">
                              <div className="flex-1 h-px bg-[#1e2d45]" />
                              <span className="text-[10px] text-slate-600 font-medium px-2 py-0.5 rounded-full bg-[#0f1623] border border-[#1e2d45] whitespace-nowrap">
                                {formatDateDivider(noteDate.toISOString())}
                              </span>
                              <div className="flex-1 h-px bg-[#1e2d45]" />
                            </div>
                          )}
                          <div className="flex justify-center my-2">
                            {(() => {
                              const inner = (
                                <>
                                  <div className="flex items-center gap-1.5 mb-1">
                                    <noteStyle.Icon className={`w-3 h-3 ${noteStyle.icon}`} strokeWidth={2.5} />
                                    <span className={`text-[10px] ${noteStyle.label} font-semibold uppercase tracking-wide`}>{noteStyle.title}</span>
                                  </div>
                                  {/* Nota fica em texto puro: o bloco inteiro já pode ser
                                      um <Link> (ver abaixo), e link dentro de link é HTML
                                      inválido — o de dentro para de funcionar. */}
                                  <p className={`text-sm whitespace-pre-wrap break-words ${noteStyle.text}`}>{displayText}</p>
                                  {item.dateLabel && (
                                    <div className={`text-[10px] ${noteStyle.date} mt-1 text-right`}>
                                      {item.dateLabel}
                                    </div>
                                  )}
                                </>
                              );
                              const baseClass = `max-w-[80%] rounded-2xl px-4 py-2.5 border shadow-sm ${noteStyle.bubble}`;
                              return eventHref ? (
                                <Link
                                  href={eventHref}
                                  className={`${baseClass} hover:brightness-125 transition-all cursor-pointer`}
                                  title="Ver no CRM"
                                >
                                  {inner}
                                </Link>
                              ) : (
                                <div className={baseClass}>{inner}</div>
                              );
                            })()}
                          </div>
                        </div>
                      );
                    }

                    const msg = item.msg;
                    const msgDateKey = new Date(msg.receivedAt).toDateString();
                    const showDivider = msgDateKey !== lastDateKey;
                    lastDateKey = msgDateKey;

                    const isOut = msg.direction === "OUTBOUND";
                    const isGroupConv = selectedConv?.phone.includes("@g.us");
                    const MEDIA_PREFIXES = ["🎵", "🎤", "🖼️", "🎥", "📎", "😄", "📍", "👤"];
                    const isMedia = MEDIA_PREFIXES.some(p => msg.body?.startsWith(p));

                    // Resolver remetente do grupo (INBOUND): nosso número ou cliente
                    const groupParticipant = isGroupConv && !isOut
                      ? resolveParticipant(msg.participantPhone, msg.participantName)
                      : null;

                    // OUTBOUND de "número da equipe" (nosso, mas SEM instância): a
                    // mensagem fica vinculada à instância que a recebeu, então o
                    // rótulo "Via {instância}" fica errado. Aqui detectamos a pessoa
                    // pelo participantPhone (não é uma instância) e mostramos o nome.
                    const teamSender = isGroupConv && isOut && msg.participantPhone
                      ? resolveParticipant(msg.participantPhone, msg.participantName)
                      : null;
                    const isTeamOutbound = !!teamSender && !teamSender.isInstance;

                    // Em grupo, mensagem INBOUND de um dos nossos números → estilo "enviado"
                    const isOursInGroup = isGroupConv && !isOut && groupParticipant?.isOurs === true;

                    // Nome do remetente para mensagens recebidas (conversa individual)
                    const contactDisplayName = !isGroupConv && !isOut
                      ? (selectedConv?.companyContact?.name ?? selectedConv?.lead?.name ?? selectedConv?.phone)
                      : null;

                    // Mensagem do agente de IA → balão diferenciado (teal + 🤖)
                    const isAiMsg = isOut && !!msg.sentByAI;

                    // Estilo do bubble
                    const bubbleStyle = isAiMsg
                      ? "bg-teal-700 text-white rounded-tr-none ring-1 ring-teal-400/40"
                      : (isOut || isOursInGroup)
                      ? "bg-indigo-600 text-white rounded-tr-none"
                      : "bg-[#0f1623] border border-[#1e2d45] text-slate-200 rounded-tl-none";
                    const bubbleAlign = isOut || isOursInGroup ? "items-end" : "items-start";

                    // ACK icon para mensagens OUTBOUND (Lucide, monotônico — Sprint 3)
                    const ackIcon = (isOut || isOursInGroup) ? (() => {
                      if (msg.ack === null || msg.ack === undefined) return null;
                      if (msg.ack <= 0)  return <Clock     className="w-3 h-3 text-indigo-300/50"     strokeWidth={2.5} aria-label="Pendente" />;
                      if (msg.ack === 1) return <Check     className="w-3 h-3 text-indigo-300/70"     strokeWidth={2.5} aria-label="Enviado" />;
                      if (msg.ack === 2) return <CheckCheck className="w-3.5 h-3.5 text-indigo-300/80" strokeWidth={2.5} aria-label="Entregue" />;
                      return            <CheckCheck className="w-3.5 h-3.5 text-sky-400"           strokeWidth={2.5} aria-label="Lido" />; // 3=read 4=played
                    })() : null;

                    // Entrega não confirmada: mensagem NOSSA parada no ✓ (ack ≤ 1,
                    // servidor aceitou mas o WhatsApp não confirmou entrega) há 3+ min.
                    // SÓ EM 1:1 — em grupo o ✓✓ exige TODOS os participantes
                    // (instâncias nossas inclusas), então qualquer aparelho interno
                    // preguiçoso gerava alarme falso com o cliente tendo recebido.
                    // ack null = mensagem antiga sem tracking → não alarmar.
                    const deliveryUnconfirmed =
                      !isGroupConv &&
                      isOut && !!msg.externalId && !msg.deletedAt &&
                      typeof msg.ack === "number" && msg.ack <= 1 &&
                      Date.now() - new Date(msg.receivedAt).getTime() > 3 * 60_000;

                    // Grupo: aponta CLIENTES sem recibo de entrega — SÓ quando há
                    // recibos por participante gravados nesta mensagem (Evolution
                    // enviando `participant` no update). Sem dado → silêncio total,
                    // nada de alarme falso por instância/aparelho interno preguiçoso.
                    const groupMissingNames: string[] | null = (() => {
                      if (!isGroupConv || !isOut || !msg.externalId || msg.deletedAt) return null;
                      const receipts = msg.receiptsByUser;
                      if (!receipts || Object.keys(receipts).length === 0) return null;
                      if (Date.now() - new Date(msg.receivedAt).getTime() < 5 * 60_000) return null;
                      const normJid = (j: string): string[] => {
                        const raw = j.replace(/@.*$/, "").replace(/\D/g, "");
                        return j.includes("@lid") ? [`lid:${raw}`] : phoneVariants(raw).map((v) => `p:${v}`);
                      };
                      const received = new Set(Object.keys(receipts).flatMap(normJid));
                      const missing = groupParticipantJids
                        .map((pp) => ({ pp, r: resolveParticipant(pp) }))
                        .filter((x): x is { pp: string; r: NonNullable<ReturnType<typeof resolveParticipant>> } => !!x.r && !x.r.isOurs)
                        .filter((x) => !normJid(x.pp).some((t) => received.has(t)))
                        .map((x) => x.r.label);
                      return missing.length > 0 ? [...new Set(missing)] : null;
                    })();

                    return (
                      <div key={msg.id} className="group/msg">
                        {showDivider && (
                          <div className="flex items-center gap-3 my-3">
                            <div className="flex-1 h-px bg-[#1e2d45]" />
                            <span className="text-[10px] text-slate-600 font-medium px-2 py-0.5 rounded-full bg-[#0f1623] border border-[#1e2d45] whitespace-nowrap">
                              {formatDateDivider(msg.receivedAt)}
                            </span>
                            <div className="flex-1 h-px bg-[#1e2d45]" />
                          </div>
                        )}
                      <div className={`flex items-end gap-1.5 ${isOut || isOursInGroup ? "flex-row-reverse" : "flex-row"}`}>
                        {/* Botão Responder — aparece no hover, para mensagens recebidas */}
                        {!isOut && !isOursInGroup && (
                          <button
                            onClick={() => { setReplyingTo(msg); replyTextareaRef.current?.focus(); }}
                            className="opacity-0 group-hover/msg:opacity-100 transition-opacity flex-shrink-0 mb-1 w-6 h-6 rounded-full bg-[#1e2d45] hover:bg-[#2a3d5a] flex items-center justify-center text-slate-400 hover:text-white text-[11px]"
                            title="Responder"
                          >
                            ↩
                          </button>
                        )}

                        {/* Botão Reagir — hover em qualquer mensagem (some em modo Visão) */}
                        {modoAtendimento !== "VISAO" && msg.externalId && (
                          <div className="relative flex-shrink-0 mb-1">
                            <button
                              onClick={() => setReactionPickerFor(reactionPickerFor === msg.id ? null : msg.id)}
                              className={`transition-opacity w-6 h-6 rounded-full bg-[#1e2d45] hover:bg-[#2a3d5a] flex items-center justify-center text-slate-400 hover:text-white text-[11px] ${
                                reactionPickerFor === msg.id ? "opacity-100" : "opacity-0 group-hover/msg:opacity-100"
                              }`}
                              title="Reagir com emoji"
                            >
                              😊
                            </button>
                            {reactionPickerFor === msg.id && (
                              <div className={`absolute bottom-full mb-1.5 z-40 flex items-center gap-0.5 bg-[#0d1525] border border-[#1e2d45] rounded-full px-1.5 py-1 shadow-2xl ${isOut || isOursInGroup ? "right-0" : "left-0"}`}>
                                {QUICK_REACTIONS.map((e) => {
                                  const mine = Object.values(msg.reactions ?? {}).find((r) => r?.fromMe)?.emoji === e;
                                  return (
                                    <button
                                      key={e}
                                      onClick={() => handleReact(msg, e)}
                                      className={`text-base leading-none rounded-full p-1 hover:scale-125 transition-transform ${mine ? "bg-indigo-500/30" : "hover:bg-white/10"}`}
                                      title={mine ? "Remover minha reação" : `Reagir com ${e}`}
                                    >
                                      {e}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Botão Apagar para todos — só mensagem NOSSA que saiu da
                            instância (o WhatsApp não revoga mensagem de terceiro,
                            nem a que saiu do celular de alguém da equipe). */}
                        {modoAtendimento !== "VISAO" && isOut && !isTeamOutbound && msg.externalId && !msg.deletedAt && (
                          <div className="relative flex-shrink-0 mb-1">
                            <button
                              onClick={() => setDeleteConfirmFor(deleteConfirmFor === msg.id ? null : msg.id)}
                              className={`transition-opacity w-6 h-6 rounded-full bg-[#1e2d45] hover:bg-red-600/80 flex items-center justify-center text-slate-400 hover:text-white ${
                                deleteConfirmFor === msg.id ? "opacity-100 bg-red-600/80 text-white" : "opacity-0 group-hover/msg:opacity-100"
                              }`}
                              title="Apagar para todos no WhatsApp"
                            >
                              <Trash2 className="w-3 h-3" strokeWidth={2.5} />
                            </button>
                            {deleteConfirmFor === msg.id && (
                              <div className="absolute bottom-full right-0 mb-1.5 z-40 w-60 bg-[#0d1525] border border-[#1e2d45] rounded-lg p-2.5 shadow-2xl text-left">
                                <p className="text-[11px] text-slate-300 leading-snug mb-2">
                                  Apagar no WhatsApp de quem recebeu? O registro continua aqui no GoHub,
                                  marcado como apagada.
                                </p>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    onClick={() => handleDeleteMessage(msg)}
                                    disabled={deletingMsgId === msg.id}
                                    className="flex-1 text-[11px] font-semibold px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-white disabled:opacity-60"
                                  >
                                    {deletingMsgId === msg.id ? "Apagando…" : "Apagar para todos"}
                                  </button>
                                  <button
                                    onClick={() => setDeleteConfirmFor(null)}
                                    className="text-[11px] px-2 py-1 rounded bg-[#1e2d45] hover:bg-[#2a3d5a] text-slate-300"
                                  >
                                    Cancelar
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        <div className={`flex flex-col ${bubbleAlign} max-w-[75%]`}>
                          <div className={`rounded-2xl px-4 py-2.5 ${bubbleStyle}`}>

                            {/* Grupo: participante é um dos nossos números → nome da instância */}
                            {isGroupConv && groupParticipant?.isOurs && (
                              <div className={`text-[10px] font-bold mb-1 truncate ${getInstanceBadgeColor(groupParticipant.label).split(" ").filter(c => c.startsWith("text-")).join(" ")}`}>
                                📤 {groupParticipant.label}
                              </div>
                            )}

                            {/* Grupo: OUTBOUND de número da equipe (nosso, sem instância)
                                → mostra o nome da pessoa, não "Via {instância}". */}
                            {isTeamOutbound && teamSender && (
                              <div className="text-[10px] font-bold mb-1 truncate text-emerald-300">
                                📤 {teamSender.label}
                              </div>
                            )}

                            {/* Grupo: participante é cliente — cor estável + clicável (nomear/mencionar) */}
                            {isGroupConv && groupParticipant && !groupParticipant.isOurs && (
                              <button
                                onClick={() => handleOpenParticipantEdit(groupParticipant.rawNorm, msg.participantPhone ?? undefined)}
                                className={`text-[10px] font-bold mb-1 truncate text-left max-w-full flex items-center gap-1 group/participant hover:opacity-80 ${getParticipantColor(groupParticipant.rawNorm)}`}
                                title="Clique para opções (nomear / mencionar)"
                              >
                                👤 {groupParticipant.label}
                                <span className="opacity-0 group-hover/participant:opacity-60 text-[9px]">✏️</span>
                              </button>
                            )}

                            {/* Individual recebido: nome do contato */}
                            {contactDisplayName && (
                              <div className="text-[10px] text-cyan-400 font-semibold mb-1 truncate">
                                {contactDisplayName}
                              </div>
                            )}

                            {/* Individual enviado / outbound direto: via instância
                                + nome do user que enviou (interno, ajuda a
                                identificar quem operou — mensagens antigas/
                                vindas do webhook ficam só com a instância). */}
                            {isOut && msg.instance && !isTeamOutbound && (
                              isAiMsg ? (
                                <div className="text-[10px] font-semibold mb-1 truncate text-teal-200 flex items-center gap-1">
                                  <Bot className="w-3 h-3" strokeWidth={2.5} /> Agente IA
                                  <span className="text-teal-300/60 font-normal">· {instDisplay(msg.instance.instanceName)}</span>
                                </div>
                              ) : (
                                <div className={`text-[10px] font-semibold mb-1 truncate ${getInstanceBadgeColor(msg.instance.instanceName).split(" ").filter(c => c.startsWith("text-")).join(" ")}`}>
                                  Via {instDisplay(msg.instance.instanceName)}
                                  {msg.sentBy?.name && (
                                    <span className="text-slate-400 font-normal"> · {msg.sentBy.name.split(" ")[0]}</span>
                                  )}
                                </div>
                              )
                            )}

                            {/* Aviso: apagada pelo remetente no WhatsApp (conteúdo mantido) */}
                            {msg.deletedAt && (
                              <div
                                className={`flex items-center gap-1 mb-1 text-[10px] font-semibold rounded-md px-1.5 py-0.5 w-fit ${
                                  isOut || isOursInGroup
                                    ? "bg-red-400/20 text-red-100"
                                    : "bg-red-500/10 text-red-400 border border-red-500/20"
                                }`}
                                title={`Apagada no WhatsApp em ${new Date(msg.deletedAt).toLocaleString("pt-BR")} — o conteúdo permanece registrado no GoHub`}
                              >
                                🗑️ {isOut || isOursInGroup ? "Apagada para todos" : "Apagada pelo remetente"}
                              </div>
                            )}

                            {/* Bloco de citação (mensagem respondida) */}
                            {msg.quotedBody && (
                              <div className={`mb-2 pl-2 border-l-2 ${isOut || isOursInGroup ? "border-indigo-300/40" : "border-slate-500/50"} rounded-sm`}>
                                <p className={`text-[11px] italic truncate ${isOut || isOursInGroup ? "text-indigo-200/70" : "text-slate-500"}`}>
                                  {msg.quotedBody}
                                </p>
                              </div>
                            )}

                            {/* Imagem inline — thumb leve; clique abre a cheia (?full=1) em nova guia.
                                LEGENDA: quando a imagem veio com comentário junto, o body é a
                                legenda (não o placeholder "🖼️ Imagem") — mostra abaixo da imagem.
                                Antes só a imagem renderizava e a legenda ficava engolida. */}
                            {msg.hasMedia && msg.mediaType?.startsWith("image/") ? (
                              <>
                                <ChatImage msgId={msg.id} isOut={isOut || isOursInGroup} />
                                {msg.body && !isMedia && msg.body !== "[imagem]" && (
                                  <LinkedText
                                    text={msg.body}
                                    className="text-sm whitespace-pre-wrap break-words mt-1.5"
                                    linkClass={isOut || isOursInGroup ? "text-indigo-100 decoration-indigo-200/60" : "text-cyan-300 decoration-cyan-400/50"}
                                  />
                                )}
                              </>
                            ) : msg.hasMedia && msg.mediaType?.startsWith("audio/") ? (
                              /* Player de áudio — preload metadata só (não baixa o áudio inteiro até dar play) */
                              <>
                                <audio controls preload="metadata" className="w-full mt-1" style={{ minWidth: 200, maxWidth: 280 }}>
                                  <source src={`/api/whatsapp/messages/${msg.id}/media`} type={msg.mediaType ?? undefined} />
                                </audio>
                                {/* Transcrição (interna) — texto do áudio logo abaixo do player */}
                                {msg.transcript ? (
                                  <div
                                    className={`mt-1.5 pl-2 border-l-2 ${isOut || isOursInGroup ? "border-indigo-300/40" : "border-slate-500/40"}`}
                                    title="Transcrição automática — só aparece aqui no GoHub"
                                  >
                                    <div className={`text-[9px] font-semibold uppercase tracking-wide mb-0.5 ${isOut || isOursInGroup ? "text-indigo-200/70" : "text-slate-500"}`}>
                                      📝 Transcrição
                                    </div>
                                    <p className={`text-[12px] leading-snug whitespace-pre-wrap break-words ${isOut || isOursInGroup ? "text-indigo-100/90" : "text-slate-300"}`}>
                                      {msg.transcript}
                                    </p>
                                  </div>
                                ) : (
                                  <button
                                    onClick={() => handleTranscribe(msg)}
                                    disabled={transcribingId === msg.id}
                                    className={`mt-1 text-[10px] font-semibold underline underline-offset-2 disabled:opacity-60 ${isOut || isOursInGroup ? "text-indigo-200/80 hover:text-white" : "text-slate-500 hover:text-slate-300"}`}
                                  >
                                    {transcribingId === msg.id ? "Transcrevendo…" : "📝 Transcrever"}
                                  </button>
                                )}
                              </>
                            ) : msg.hasMedia ? (
                              /* Documento (PDF, planilha, zip...). O arquivo
                                 NÃO mora no banco — "Baixar" busca na Evolution
                                 na hora e entrega com o nome original.
                                 LEGENDA: quando veio com comentário junto, o
                                 body é a legenda (não o "📎 nome") — mostra
                                 abaixo do card. */
                              <>
                                <a
                                  href={`/api/whatsapp/messages/${msg.id}/media?download=1`}
                                  download={msg.fileName ?? undefined}
                                  title={`Baixar ${msg.fileName ?? "arquivo"}`}
                                  className={`mt-0.5 flex items-center gap-2.5 rounded-lg border px-2.5 py-2 transition-colors ${isOut || isOursInGroup ? "bg-black/15 border-white/15 hover:bg-black/30" : "bg-black/20 border-white/10 hover:bg-black/35"}`}
                                  style={{ minWidth: 190, maxWidth: 300 }}
                                >
                                  <span className="text-xl leading-none flex-shrink-0">
                                    {docIcon(msg.mediaType ?? "", msg.fileName ?? "")}
                                  </span>
                                  <span className="min-w-0 flex-1">
                                    <span className={`block text-xs font-semibold truncate ${isOut || isOursInGroup ? "text-white" : "text-slate-200"}`}>
                                      {msg.fileName ?? "Arquivo"}
                                    </span>
                                    <span className={`block text-[10px] ${isOut || isOursInGroup ? "text-indigo-200/80" : "text-slate-500"}`}>
                                      {msg.fileSize ? `${formatFileSize(msg.fileSize)} · ` : ""}Baixar
                                    </span>
                                  </span>
                                  <Download size={14} className={`flex-shrink-0 ${isOut || isOursInGroup ? "text-indigo-200" : "text-slate-400"}`} />
                                </a>
                                {msg.body && !isMedia && msg.body !== "[documento]" && (
                                  <LinkedText
                                    text={msg.body}
                                    className="text-sm whitespace-pre-wrap break-words mt-1.5"
                                    linkClass={isOut || isOursInGroup ? "text-indigo-100 decoration-indigo-200/60" : "text-cyan-300 decoration-cyan-400/50"}
                                  />
                                )}
                              </>
                            ) : (
                              <LinkedText
                                text={msg.body}
                                className={`text-sm whitespace-pre-wrap break-words ${isMedia ? (isOut || isOursInGroup ? "italic text-indigo-200" : "italic text-slate-400") : ""}`}
                                linkClass={isOut || isOursInGroup ? "text-indigo-100 decoration-indigo-200/60" : "text-cyan-300 decoration-cyan-400/50"}
                              />
                            )}

                            {/* Preview de link (YouTube, Instagram, qualquer
                                site). Quem gera é o WhatsApp de quem mandou —
                                a gente só mostra o que já veio junto. Card
                                inteiro clicável: abre o link em outra guia. */}
                            {msg.linkPreview?.url && (
                              <a
                                href={msg.linkPreview.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={`Abrir ${msg.linkPreview.host ?? msg.linkPreview.url}`}
                                className={`mt-1.5 flex items-stretch rounded-lg border overflow-hidden transition-colors ${
                                  isOut || isOursInGroup
                                    ? "bg-black/15 border-white/15 hover:bg-black/30"
                                    : "bg-black/20 border-white/10 hover:bg-black/35"
                                }`}
                              >
                                {msg.linkPreview.hasThumb && (
                                  <img
                                    src={`/api/whatsapp/messages/${msg.id}/link-thumb`}
                                    alt=""
                                    loading="lazy"
                                    className="w-16 h-16 object-cover flex-shrink-0 bg-black/30"
                                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                                  />
                                )}
                                <div className="min-w-0 flex-1 p-2">
                                  {msg.linkPreview.title && (
                                    <div className={`text-[11px] font-semibold leading-snug line-clamp-2 ${isOut || isOursInGroup ? "text-white" : "text-slate-200"}`}>
                                      {msg.linkPreview.title}
                                    </div>
                                  )}
                                  {msg.linkPreview.description && (
                                    <div className={`text-[10px] leading-snug line-clamp-2 mt-0.5 ${isOut || isOursInGroup ? "text-indigo-100/70" : "text-slate-400"}`}>
                                      {msg.linkPreview.description}
                                    </div>
                                  )}
                                  {msg.linkPreview.host && (
                                    <div className={`text-[9px] uppercase tracking-wide mt-1 truncate ${isOut || isOursInGroup ? "text-indigo-200/60" : "text-slate-500"}`}>
                                      {msg.linkPreview.host}
                                    </div>
                                  )}
                                </div>
                              </a>
                            )}
                            {/* Reações (emoji) — agrupadas por emoji, tooltip com quem reagiu */}
                            {msg.reactions && Object.keys(msg.reactions).length > 0 && (() => {
                              const grouped = new Map<string, string[]>(); // emoji → nomes
                              for (const [rKey, r] of Object.entries(msg.reactions)) {
                                if (!r?.emoji) continue;
                                // Nome de quem reagiu: nós → "Você"; contato → nome salvo/
                                // pushName via resolveParticipant (mesma resolução dos balões),
                                // fallback pro nome do webhook ou telefone formatado.
                                let who: string;
                                if (r.fromMe) {
                                  who = "Você";
                                } else {
                                  const rp = resolveParticipant(rKey, r.name ?? null);
                                  who = rp?.label || r.name || rKey.replace(/@.*$/, "");
                                }
                                const arr = grouped.get(r.emoji) ?? [];
                                arr.push(who);
                                grouped.set(r.emoji, arr);
                              }
                              if (grouped.size === 0) return null;
                              return (
                                <div className={`flex items-center gap-1 mt-1.5 flex-wrap ${isOut || isOursInGroup ? "justify-end" : "justify-start"}`}>
                                  {[...grouped.entries()].map(([emoji, whos]) => (
                                    <span
                                      key={emoji}
                                      title={whos.join(", ")}
                                      className={`inline-flex items-center gap-0.5 text-[12px] leading-none rounded-full px-1.5 py-1 border ${
                                        isOut || isOursInGroup
                                          ? "bg-white/15 border-white/20"
                                          : "bg-[#161f30] border-[#1e2d45]"
                                      }`}
                                    >
                                      {emoji}
                                      {whos.length > 1 && (
                                        <span className={`text-[9px] font-semibold ${isOut || isOursInGroup ? "text-indigo-100" : "text-slate-400"}`}>{whos.length}</span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              );
                            })()}
                            <div className={`flex items-center gap-1.5 mt-1 flex-wrap ${isOut || isOursInGroup ? "justify-end" : "justify-start"}`}>
                              <span className={`text-[10px] ${isOut || isOursInGroup ? "text-indigo-200/60" : "text-slate-600"}`}>
                                {/* dd/mm + hora no próprio balão — o separador de
                                    data some ao rolar e dava trabalho saber de
                                    quando era cada mensagem. */}
                                {new Date(msg.receivedAt).toLocaleString("pt-BR", {
                                  day: "2-digit", month: "2-digit",
                                  hour: "2-digit", minute: "2-digit",
                                }).replace(",", " ·")}
                              </span>
                              {ackIcon}
                              {deliveryUnconfirmed && (
                                <span
                                  title={"O WhatsApp ainda não confirmou a entrega desta mensagem (parada no ✓) — o cliente pode não ter recebido.\n\nO que fazer: peça pro cliente te mandar qualquer mensagem (reconstrói a sessão) e reenvie. Persistindo, use Reconectar na instância (Configurações → Instâncias)."}
                                  className="text-[9px] font-semibold text-amber-300 bg-amber-500/15 border border-amber-500/30 rounded-full px-1.5 py-0.5 leading-none cursor-help"
                                >
                                  ⚠️ entrega não confirmada
                                </span>
                              )}
                              {groupMissingNames && (
                                <span
                                  title={`Sem recibo de entrega: ${groupMissingNames.join(", ")}.\n\nO WhatsApp confirmou a entrega pros demais participantes, mas não pra este(s) — a sessão pode estar quebrada. Peça pra pessoa te mandar qualquer mensagem e reenvie; persistindo, use Reconectar na instância.`}
                                  className="text-[9px] font-semibold text-amber-300 bg-amber-500/15 border border-amber-500/30 rounded-full px-1.5 py-0.5 leading-none cursor-help"
                                >
                                  ⚠️ sem confirmação: {groupMissingNames.slice(0, 2).join(", ")}{groupMissingNames.length > 2 ? ` +${groupMissingNames.length - 2}` : ""}
                                </span>
                              )}
                              {msg.campaign && (
                                <span className="text-[10px] text-indigo-400/70">📣 {msg.campaign.name}</span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                      </div>
                    );
                  });
                  })()
                )}
                {/* Popup de edição de participante de grupo */}
                {editingParticipant && (
                  <div className="sticky bottom-2 mx-auto w-full max-w-sm bg-[#0d1525] border border-indigo-500/30 rounded-2xl p-4 shadow-2xl z-30">
                    {/* Header comum */}
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-indigo-300 text-xs font-semibold">
                        {participantMarkMode === "mine" ? "📤 Associar ao meu número" : participantMarkMode === "contact" ? "👤 Nomear contato" : "⚙️ O que deseja fazer?"}
                      </p>
                      <button
                        onClick={() => { setEditingParticipant(null); setParticipantMarkMode(null); }}
                        className="text-slate-600 hover:text-slate-300 text-xs"
                      >✕</button>
                    </div>
                    <p className="text-slate-600 text-[10px] mb-3 font-mono">{editingParticipant}</p>

                    {/* Modo: escolha inicial */}
                    {participantMarkMode === null && (
                      <div className="space-y-2">
                        <button
                          onClick={() => setParticipantMarkMode("contact")}
                          className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-[#0f1623] border border-[#1e2d45] hover:border-indigo-500/50 text-left transition-colors group"
                        >
                          <span className="text-xl">👤</span>
                          <div>
                            <p className="text-white text-xs font-medium group-hover:text-indigo-300 transition-colors">Nomear contato</p>
                            <p className="text-slate-600 text-[10px]">Salvar nome ou vincular a uma empresa cliente</p>
                          </div>
                        </button>
                        <button
                          onClick={() => setParticipantMarkMode("mine")}
                          className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-[#0f1623] border border-[#1e2d45] hover:border-emerald-500/50 text-left transition-colors group"
                        >
                          <span className="text-xl">📤</span>
                          <div>
                            <p className="text-white text-xs font-medium group-hover:text-emerald-300 transition-colors">É meu número</p>
                            <p className="text-slate-600 text-[10px]">Associar este número a uma das minhas instâncias WhatsApp</p>
                          </div>
                        </button>
                        {/* Número da equipe — nosso, mas sem instância no LeadHub. */}
                        <button
                          onClick={handleMarkAsTeam}
                          disabled={markingAsTeam}
                          className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-[#0f1623] border border-[#1e2d45] hover:border-teal-500/50 text-left transition-colors disabled:opacity-50 group"
                        >
                          <span className="text-xl">👥</span>
                          <div>
                            <p className="text-white text-xs font-medium group-hover:text-teal-300 transition-colors">
                              {markingAsTeam ? "Salvando..." : "É número da nossa equipe"}
                            </p>
                            <p className="text-slate-600 text-[10px]">Celular de um colaborador (sem conexão no GoHub). As mensagens dele nos grupos passam a aparecer como nossas.</p>
                          </div>
                        </button>
                        {/* Mencionar — só em grupo. Insere @ desta pessoa no campo. */}
                        {selectedConv?.phone.includes("@g.us") && (
                          <button
                            onClick={() => {
                              const src = editingParticipantJid ?? editingParticipant ?? "";
                              let token: string; let jid: string;
                              if (src.includes("@lid")) {
                                token = src.replace("@lid", "").replace(/\D/g, "");
                                jid = `${token}@lid`;
                              } else {
                                token = src.replace(/\D/g, "");
                                jid = `${token}@s.whatsapp.net`;
                              }
                              const label = (editingParticipant && participantNames[editingParticipant]) || editingParticipant || token;
                              if (token) addMention({ jid, token, label });
                              setEditingParticipant(null);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-[#0f1623] border border-[#1e2d45] hover:border-violet-500/50 text-left transition-colors group"
                          >
                            <span className="text-xl">✍️</span>
                            <div>
                              <p className="text-white text-xs font-medium group-hover:text-violet-300 transition-colors">Mencionar no grupo</p>
                              <p className="text-slate-600 text-[10px]">Insere o @ desta pessoa na mensagem que você vai enviar</p>
                            </div>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Modo: nomear contato */}
                    {participantMarkMode === "contact" && (
                      <>
                        <input
                          autoFocus
                          type="text"
                          value={participantNameInput}
                          onChange={(e) => setParticipantNameInput(e.target.value)}
                          placeholder="Nome do contato..."
                          className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500 mb-2"
                        />
                        {/* Vincular a empresa */}
                        <div className="mb-3">
                          <input
                            type="text"
                            value={participantCompanySearch}
                            onChange={(e) => { setParticipantCompanySearch(e.target.value); if (e.target.value.length >= 1) searchParticipantCompanies(e.target.value); else setParticipantCompanyResults([]); }}
                            placeholder="Empresa (opcional)..."
                            className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-1.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                          />
                          {participantCompanyResults.length > 0 && (
                            <div className="mt-1 space-y-0.5 max-h-32 overflow-y-auto">
                              {participantCompanyResults.map((c) => (
                                <button
                                  key={c.id}
                                  onClick={() => { handleSaveParticipant(c.id); }}
                                  disabled={savingParticipant}
                                  className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg bg-[#0f1623] border border-[#1e2d45] hover:border-indigo-500/50 text-left text-xs transition-colors disabled:opacity-50"
                                >
                                  <span className="text-white">{c.name}</span>
                                  <span className="text-indigo-400 text-[10px]">{savingParticipant ? "..." : "Salvar →"}</span>
                                </button>
                              ))}
                            </div>
                          )}
                          {participantCompanies[editingParticipant] && (
                            <p className="text-amber-400 text-[10px] mt-1">🏢 Empresa atual: {participantCompanies[editingParticipant].name}</p>
                          )}
                        </div>
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleSaveParticipant()}
                            disabled={savingParticipant}
                            className="flex-1 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-50 transition-colors"
                          >
                            {savingParticipant ? "Salvando..." : "Salvar nome"}
                          </button>
                          <button
                            onClick={() => setParticipantMarkMode(null)}
                            className="px-3 py-1.5 rounded-lg bg-[#0f1623] border border-[#1e2d45] text-slate-400 text-xs hover:text-white transition-colors"
                          >
                            ← Voltar
                          </button>
                        </div>
                      </>
                    )}

                    {/* Modo: marcar como meu número */}
                    {participantMarkMode === "mine" && (
                      <>
                        <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-lg px-3 py-2 mb-3">
                          <p className="text-emerald-300 text-[11px] font-medium">Qual chip/WhatsApp da agência usa este número?</p>
                          <p className="text-slate-500 text-[10px] mt-0.5">Escolha a conexão correspondente. O número será vinculado e reconhecido em todos os grupos.</p>
                        </div>
                        <div className="space-y-1.5 max-h-48 overflow-y-auto">
                          {instances.map((inst) => {
                            const badgeColor = getInstanceBadgeColor(inst.instanceName);
                            const isConnected = inst.status === "CONNECTED";
                            return (
                              <button
                                key={inst.id}
                                onClick={() => handleMarkAsMine(inst.id)}
                                disabled={markingAsMine}
                                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-[#0f1623] border border-[#1e2d45] hover:border-emerald-500/50 text-left transition-colors disabled:opacity-50 group"
                              >
                                <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${isConnected ? "bg-green-400" : "bg-slate-600"}`} />
                                <div className="flex-1 min-w-0">
                                  <p className={`text-xs font-semibold truncate ${badgeColor.split(" ").filter((c) => c.startsWith("text-")).join(" ")}`}>
                                    {instDisplay(inst.instanceName)}
                                  </p>
                                  {inst.phone ? (
                                    <p className="text-slate-400 text-[10px] font-mono truncate">
                                      {inst.phone.replace(/(\d{2})(\d{2})(\d{4,5})(\d{4})/, "+$1 ($2) $3-$4")}
                                    </p>
                                  ) : (
                                    <p className="text-slate-600 text-[10px]">Sem número configurado</p>
                                  )}
                                </div>
                                <span className="text-emerald-400 text-[11px] font-semibold group-hover:text-emerald-300 transition-colors flex-shrink-0">
                                  {markingAsMine ? "salvando..." : "Este! →"}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        <button
                          onClick={() => setParticipantMarkMode(null)}
                          className="mt-3 w-full py-1.5 rounded-lg bg-[#0f1623] border border-[#1e2d45] text-slate-400 text-xs hover:text-white transition-colors"
                        >
                          ← Voltar
                        </button>
                      </>
                    )}
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>

              {/* Painel de notas — abre via menu '+ Ações → Nota interna'.
                  Funciona com ou sem Lead associado: notas vão pra
                  ConversationNote (sempre) e Lead.notes (quando há lead). */}
              {showNotesPanel && (
                <div className="flex-shrink-0 border-t border-[#1e2d45]">
                  <div className="flex items-center justify-between px-4 pt-2.5">
                    <div className="flex items-center gap-2">
                      <StickyNote className="w-3.5 h-3.5 text-amber-400" strokeWidth={2.25} />
                      <span className="text-slate-300 text-xs font-semibold">Nota interna do atendimento</span>
                      {parsedNotes.length > 0 && (
                        <span className="text-[10px] text-slate-600 bg-white/5 px-1.5 py-0.5 rounded-full">
                          {parsedNotes.length}
                        </span>
                      )}
                    </div>
                    <button
                      onClick={() => setShowNotesPanel(false)}
                      title="Fechar painel de notas"
                      className="text-slate-500 hover:text-white text-lg leading-none"
                    >
                      ×
                    </button>
                  </div>
                  <div className="px-4 pb-3 pt-2 space-y-3">
                    {/* Input nova nota */}
                    <form onSubmit={handleAddNote} className="flex gap-2">
                      <input
                        type="text"
                        value={newNote}
                        onChange={(e) => setNewNote(e.target.value)}
                        placeholder="Adicionar nota... (ex: cliente pediu proposta, voltará semana que vem)"
                        className="flex-1 bg-[#0a0f1a] border border-[#1e2d45] rounded-lg px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                      />
                      <button
                        type="submit"
                        disabled={savingNote || !newNote.trim()}
                        className="px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-500 disabled:opacity-40 flex-shrink-0"
                      >
                        {savingNote ? "..." : "Salvar"}
                      </button>
                    </form>

                    {/* Lista de notas */}
                    {parsedNotes.length > 0 && (
                      <div className="space-y-2 max-h-40 overflow-y-auto">
                        {parsedNotes.map((note, i) => (
                          <div key={i} className="flex gap-2.5 bg-[#0a0f1a] rounded-lg px-3 py-2">
                            <div className="flex-1 min-w-0">
                              <p className="text-slate-200 text-xs leading-relaxed whitespace-pre-wrap">{note.text}</p>
                            </div>
                            {note.date && (
                              <span className="flex-shrink-0 text-slate-600 text-[10px] font-mono mt-0.5">{note.date}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {parsedNotes.length === 0 && (
                      <p className="text-slate-600 text-xs">Nenhuma nota ainda. Adicione informações sobre o atendimento acima.</p>
                    )}
                  </div>
                </div>
              )}

              {/* Reply / Modo Visão — em VISAO o form de envio é substituído
                  por uma faixa explicativa. Equipe responde pelo celular; o
                  webhook da Evolution captura outbound automaticamente. */}
              {modoAtendimento === "VISAO" ? (
                <div className="flex-shrink-0 border-t border-[#1e2d45] px-4 py-3 bg-amber-500/5">
                  <div className="flex items-start gap-2.5">
                    <span className="text-amber-400 text-base leading-none mt-0.5">👁️</span>
                    <div className="flex-1 min-w-0">
                      <p className="text-amber-300 text-xs font-semibold">Modo Visão — somente leitura</p>
                      <p className="text-amber-400/70 text-[11px] mt-0.5 leading-relaxed">
                        Sua empresa está em <strong>modo Visão</strong>. Responda este cliente pelo WhatsApp do celular — o GoHub registra suas respostas automaticamente e atualiza o status da conversa.
                      </p>

                      {/* Ações de CRM disponíveis mesmo sem composer:
                          - sem lead ativo → Criar Lead
                          - com lead → mover etapa no pipeline */}
                      {hasCrmModule && !selectedConv.phone.includes("@g.us") && (
                        <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                          {!isActiveLead && !isActiveOportunidade ? (
                            <button
                              type="button"
                              onClick={() => { setShowConvertForm(true); setShowOportunidadeForm(false); setShowTicketForm(false); }}
                              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500/15 border border-blue-500/30 text-blue-300 text-xs font-medium hover:bg-blue-500/25 transition-colors"
                            >
                              <Target className="w-3.5 h-3.5" strokeWidth={2.5} /> Criar Lead
                            </button>
                          ) : (() => {
                            const lead = selectedConv.lead;
                            if (!lead) return null;
                            const pipe = lead.pipeline ?? "LEADS";
                            const stages = pipelineStages
                              .filter((s) => s.pipeline === pipe && (!selectedConv.companyId || s.companyId === selectedConv.companyId))
                              .sort((a, b) => a.order - b.order);
                            return (
                              <div className="flex items-center gap-1.5">
                                <span className="text-amber-400/70 text-[11px]">Etapa:</span>
                                {stages.length > 0 ? (
                                  <select
                                    value={lead.pipelineStage ?? ""}
                                    onChange={(e) => handleMoveLeadStage(e.target.value)}
                                    disabled={movingStage}
                                    className="bg-[#0f1623] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500 disabled:opacity-50"
                                  >
                                    {!lead.pipelineStage && <option value="">— Selecione —</option>}
                                    {stages.map((s) => (
                                      <option key={s.name} value={s.name}>{s.name}</option>
                                    ))}
                                  </select>
                                ) : (
                                  <span className="text-slate-500 text-[11px]">Nenhuma etapa configurada</span>
                                )}
                                <Link
                                  href={`/crm/${pipe === "OPORTUNIDADES" ? "oportunidades" : "leads"}?lead=${lead.id}`}
                                  className="text-[11px] text-indigo-400 hover:text-indigo-300 font-medium"
                                >
                                  abrir no CRM ↗
                                </Link>
                              </div>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
              <div className="flex-shrink-0 border-t border-[#1e2d45] px-4 py-3">
                {/* Seletor de instância foi movido para o menu '+ Ações → Envio → Trocar instância'.
                    A instância atual aparece no placeholder do textarea ('Escreva via ...'). */}
                {/* Mensagens agendadas desta conversa (cancelar / ver falhas) */}
                <ScheduledList
                  phone={selectedConv.phone}
                  companyId={selectedConv.companyId}
                  reloadKey={scheduledReloadKey}
                />
                {scheduleNotice && (
                  <div className="mb-2 flex items-center gap-2 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-1.5">
                    <span className="text-emerald-300 text-xs flex-1">{scheduleNotice}</span>
                    <button onClick={() => setScheduleNotice(null)} className="text-emerald-300/70 hover:text-white text-xs">✕</button>
                  </div>
                )}
                <ScheduleMessageModal
                  open={showScheduleModal}
                  onClose={() => setShowScheduleModal(false)}
                  instanceId={currentSendInstance?.id ?? null}
                  instanceLabel={instDisplay(currentSendInstance?.instanceName) || "—"}
                  phone={selectedConv.phone}
                  initialText={replyText}
                  initialImage={pendingMedia ? { base64: pendingMedia.base64, mimeType: pendingMedia.mimeType, previewUrl: pendingMedia.previewUrl } : null}
                  signature={includeSignature && userSignature ? userSignature : null}
                  compressImage={compressImageFile}
                  onScheduled={(count) => {
                    setReplyText("");
                    setPendingMedia(null);
                    setScheduledReloadKey((k) => k + 1);
                    setScheduleNotice(count > 1 ? `✓ ${count} mensagens agendadas.` : "✓ Mensagem agendada.");
                  }}
                />
                {replyError && (
                  <div className="mb-2 flex items-start gap-2 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                    <span className="text-red-400 text-sm flex-shrink-0">⚠️</span>
                    <span className="text-red-400 text-xs">{replyError}</span>
                  </div>
                )}

                {/* Emoji picker simples */}
                {showEmojiPicker && (
                  <div className="mb-2 p-2 bg-[#0a0f1a] border border-[#1e2d45] rounded-xl flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                    {["😀","😂","😊","😍","🤔","😢","😡","👍","👎","🙏","❤️","🔥","✅","⚠️","🎉","💪","👋","🤝","💡","📋","📞","💰","🗓️","✉️","🚀","⏰","🎯","📢","🔔","💬","👀","✏️","🏢","📊","🤩","😎","🥳","💯","🙌","🫡"].map((e) => (
                      <button
                        key={e}
                        type="button"
                        onClick={() => {
                          const ta = replyTextareaRef.current;
                          if (!ta) { setReplyText((t) => t + e); return; }
                          const start = ta.selectionStart ?? replyText.length;
                          const end = ta.selectionEnd ?? replyText.length;
                          const next = replyText.slice(0, start) + e + replyText.slice(end);
                          setReplyText(next);
                          setTimeout(() => { ta.selectionStart = ta.selectionEnd = start + e.length; ta.focus(); }, 0);
                        }}
                        className="text-lg hover:scale-125 transition-transform leading-none"
                      >
                        {e}
                      </button>
                    ))}
                  </div>
                )}

                {/* Preview da citação (fora do flex row do form pra não competir
                    espaço com a textarea — antes ficava ao lado do botão Ações
                    e empurrava o campo de digitar pra fora da tela). */}
                {replyingTo && (
                  <div className="mb-2 flex items-start gap-2 bg-[#0f1623] border border-[#1e2d45] rounded-lg px-3 py-2">
                    <div className="flex-1 min-w-0 border-l-2 border-indigo-400 pl-2">
                      <p className="text-[10px] text-indigo-400 font-semibold mb-0.5">
                        {replyingTo.direction === "OUTBOUND" ? "Você" : (selectedConv?.companyContact?.name ?? selectedConv?.lead?.name ?? selectedConv?.phone)}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">{replyingTo.body}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      className="text-slate-600 hover:text-white text-sm flex-shrink-0 mt-0.5"
                    >✕</button>
                  </div>
                )}

                {/* Preview do anexo de imagem (acima do form) */}
                {pendingMedia && (
                  <div className="mb-2 bg-[#0f1623] border border-indigo-500/30 rounded-xl p-2 flex items-center gap-3">
                    {pendingMedia.kind === "document" ? (
                      <span className="w-14 h-14 flex items-center justify-center rounded-lg bg-black/30 text-2xl flex-shrink-0">
                        {docIcon(pendingMedia.mimeType, pendingMedia.fileName ?? "")}
                      </span>
                    ) : (
                      <img
                        src={pendingMedia.previewUrl}
                        alt="Preview"
                        className="w-14 h-14 object-cover rounded-lg flex-shrink-0"
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-white text-xs font-semibold truncate">
                        {pendingMedia.kind === "document" ? (pendingMedia.fileName ?? "Arquivo anexado") : "Imagem anexada"}
                      </p>
                      <p className="text-slate-500 text-[10px]">
                        {pendingMedia.kind === "document" ? "" : "JPEG · "}{formatFileSize(pendingMedia.sizeBytes ?? pendingMedia.sizeKB * 1024)} · vai com a legenda do campo abaixo
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingMedia(null);
                        setMediaError(null);
                        if (mediaInputRef.current) mediaInputRef.current.value = "";
                      }}
                      title={pendingMedia.kind === "document" ? "Remover arquivo" : "Remover imagem"}
                      className="text-slate-500 hover:text-red-400 text-lg leading-none px-2"
                    >×</button>
                  </div>
                )}
                {mediaError && (
                  <div className="mb-2 bg-red-500/10 border border-red-500/30 text-red-400 text-xs rounded-lg px-3 py-1.5">
                    {mediaError}
                  </div>
                )}

                {/* No celular o campo de texto ocupa a linha inteira e os botões
                    descem pra linha de baixo — numa só linha o campo ficava com
                    uns 60px de largura, impossível de escrever. */}
                <form onSubmit={handleReply} className="relative flex items-end gap-2 max-md:flex-wrap">

                  {/* ── Botão + Ações (abre para cima) ── */}
                  {(() => {
                    const isLeadInFinalStage = !!(selectedConv.lead?.pipelineStage && finalStageNames.includes(selectedConv.lead.pipelineStage));
                    const isTicketFinal = openTicket?.status === "RESOLVED" || openTicket?.status === "CLOSED";
                    return (
                      <div className="relative flex-shrink-0" ref={actionsMenuRef}>
                        <button
                          type="button"
                          onClick={() => setShowActionsMenu(!showActionsMenu)}
                          className={`flex items-center gap-1 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                            showActionsMenu
                              ? "bg-indigo-600 border-indigo-500 text-white"
                              : "bg-[#0f1623] border-[#1e2d45] text-slate-400 hover:text-white hover:border-slate-500"
                          }`}
                          style={{ height: "42px" }}
                        >
                          + <span className="hidden sm:inline ml-0.5">Ações</span> <span className="text-[10px] opacity-60">{showActionsMenu ? "▾" : "▴"}</span>
                        </button>

                        {showActionsMenu && (
                          <div className="absolute left-0 bottom-full mb-2 w-72 bg-[#0d1525] border border-[#1e2d45] rounded-xl shadow-2xl z-50 overflow-hidden py-1 max-h-[80vh] overflow-y-auto">

                            {/* ── ENVIO ── (trocar instância + nota interna) */}
                            {(() => {
                              const eligibleInstances = instances.filter(
                                (i) => !selectedConv?.companyId || i.company?.id === selectedConv.companyId
                              );
                              // Em conversa pessoal a instância é travada (o
                              // cliente falou com UM número; trocar abre outra
                              // conversa pra ele). Mostra qual é, sem permitir
                              // troca. Selector só editável em grupo.
                              if (sendInstanceLocked) {
                                return (
                                  <>
                                    <div className="px-3 pt-2.5 pb-1.5">
                                      <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-2 flex items-center gap-1.5"><Send className="w-3 h-3" strokeWidth={2.5} /> Envio</p>
                                      <div className="flex items-center gap-1.5 text-xs text-slate-400 bg-[#0f1623] border border-[#1e2d45] rounded-lg px-2 py-1.5">
                                        <span className="text-slate-500">Via</span>
                                        <span className="text-slate-200 font-medium">{instDisplay(currentSendInstance?.instanceName) || "—"}</span>
                                        <span className="ml-auto text-[9px] text-slate-600">🔒 fixo nesta conversa</span>
                                      </div>
                                    </div>
                                    <div className="border-t border-[#1e2d45] my-1" />
                                  </>
                                );
                              }
                              const showInstancePicker = eligibleInstances.length > 1;
                              if (!showInstancePicker) return null;
                              return (
                                <>
                                  <div className="px-3 pt-2.5 pb-1.5">
                                    <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-2 flex items-center gap-1.5"><Send className="w-3 h-3" strokeWidth={2.5} /> Envio</p>
                                    <label className="block text-slate-500 text-[10px] mb-1">Responder via</label>
                                    <select
                                      value={sendInstanceOverride || currentSendInstance?.id || ""}
                                      onChange={(e) => {
                                        const id = e.target.value;
                                        setSendInstanceOverride(id);
                                        if (selectedConv?.phone.includes("@g.us")) selectGroupInstance(id);
                                      }}
                                      className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                    >
                                      {eligibleInstances.map((i) => (
                                        <option key={i.id} value={i.id}>
                                          {instDisplay(i.instanceName)} {i.status === "CONNECTED" ? "✓" : "⚠"}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div className="border-t border-[#1e2d45] my-1" />
                                </>
                              );
                            })()}

                            {/* Nota interna (link para abrir o painel já existente) */}
                            <div className="px-3 py-1.5">
                              <button
                                type="button"
                                onClick={() => { setShowNotesPanel(true); setShowActionsMenu(false); }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                              >
                                <StickyNote className="w-4 h-4 text-amber-400" strokeWidth={2.25} />
                                Nota interna do atendimento
                              </button>
                            </div>

                            <div className="border-t border-[#1e2d45] my-1" />

                            {/* ── Aguardando cliente ── (com data obrigatória) */}
                            <div className="px-3 pt-2.5 pb-1.5">
                              <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-2 flex items-center gap-1.5">
                                <Hourglass className="w-3 h-3" strokeWidth={2.5} /> Aguardando cliente
                              </p>

                              {/* Atalhos rápidos — escolhe um deles e a data já fica preenchida.
                                  Cobrem os casos mais comuns: 1h/4h pra reunião, amanhã 9h pra
                                  follow-up curto, 3d/7d pra clientes que precisam decidir. */}
                              <div className="flex flex-wrap gap-1 mb-2">
                                {([
                                  { label: "1h",     getDate: () => new Date(Date.now() + 60 * 60_000) },
                                  { label: "4h",     getDate: () => new Date(Date.now() + 4 * 60 * 60_000) },
                                  { label: "Amanhã", getDate: () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; } },
                                  { label: "3 dias", getDate: () => new Date(Date.now() + 3 * 24 * 60 * 60_000) },
                                  { label: "1 sem",  getDate: () => new Date(Date.now() + 7 * 24 * 60 * 60_000) },
                                ]).map(({ label, getDate }) => (
                                  <button
                                    key={label}
                                    type="button"
                                    onClick={() => {
                                      const d = getDate();
                                      // datetime-local quer string em horário local sem timezone
                                      const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
                                        .toISOString().slice(0, 16);
                                      setExpectedReturn(local);
                                    }}
                                    className="px-2 py-0.5 rounded-md bg-[#0f1623] border border-[#1e2d45] text-[10px] text-slate-400 hover:text-purple-300 hover:border-purple-500/40 transition-colors"
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>

                              <div className="flex gap-2">
                                <input
                                  type="datetime-local"
                                  value={expectedReturn}
                                  onChange={(e) => setExpectedReturn(e.target.value)}
                                  className="flex-1 bg-[#0f1623] border border-[#1e2d45] rounded-lg px-2 py-1.5 text-xs text-white focus:outline-none focus:border-purple-500"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowActionsMenu(false);
                                    handleSetAttendance("SCHEDULED");
                                  }}
                                  disabled={savingAttendance || !expectedReturn}
                                  className="px-2.5 py-1.5 rounded-lg text-white text-xs font-medium bg-purple-600 hover:bg-purple-500 disabled:opacity-40 disabled:cursor-not-allowed"
                                  title={!expectedReturn ? "Escolha uma data ou um atalho acima" : "Agendar retorno"}
                                >
                                  Agendar
                                </button>
                              </div>
                            </div>

                            {/* Mudar responsável / Transferir */}
                            {(scopedSetores.length + scopedAtendentes.length > 0) && (
                              <div className="px-3 py-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowTransferModal(true);
                                    setTransferSetorId(selectedConv?.conversation?.setorId ?? "");
                                    setTransferAssigneeId("");
                                    setTransferNote("");
                                    setShowActionsMenu(false);
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                                >
                                  <ArrowRightLeft className="w-4 h-4 text-violet-400" strokeWidth={2.25} />
                                  Mudar responsável / Transferir
                                </button>
                              </div>
                            )}

                            <div className="border-t border-[#1e2d45] my-1" />

                            {/* ── Classificar ── */}
                            {(() => {
                              // isActiveLead / isActiveOportunidade já estão no escopo (useMemo no topo)
                              return (
                                <div className="px-3 py-1.5">
                                  <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-2">Classificar</p>
                                  <div className="space-y-0.5">
                                    {/* CRM: Lead/Oportunidade — escondido se módulo CRM desabilitado.
                                        "Vincular Prospect" também depende do CRM. */}
                                    {hasCrmModule && (isActiveLead || isActiveOportunidade) && (
                                      <Link
                                        href={`/crm/${isActiveOportunidade ? "oportunidades" : "leads"}?lead=${selectedConv.lead!.id}`}
                                        onClick={() => setShowActionsMenu(false)}
                                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-emerald-400/80 hover:bg-emerald-500/5 transition-colors text-left"
                                      >
                                        {isActiveOportunidade
                                          ? <DollarSign className="w-4 h-4 text-amber-400" strokeWidth={2.25} />
                                          : <Target     className="w-4 h-4 text-blue-400"  strokeWidth={2.25} />}
                                        Já é {isActiveOportunidade ? "Oportunidade" : "Lead"} · ver no CRM
                                      </Link>
                                    )}
                                    {hasCrmModule && !isActiveLead && !isActiveOportunidade && (
                                      <button
                                        type="button"
                                        onClick={() => { setShowConvertForm(true); setShowTicketForm(false); setShowOportunidadeForm(false); setShowLinkProspect(false); setShowAddCompany(false); setShowActionsMenu(false); }}
                                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                                      >
                                        <Target className="w-4 h-4 text-blue-400" strokeWidth={2.25} />
                                        Criar Lead
                                      </button>
                                    )}
                                    {hasCrmModule && !isActiveOportunidade && (
                                      <button
                                        type="button"
                                        onClick={() => { setShowOportunidadeForm(true); setShowConvertForm(false); setShowTicketForm(false); setShowLinkProspect(false); setShowAddCompany(false); setShowActionsMenu(false); }}
                                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                                      >
                                        <DollarSign className="w-4 h-4 text-amber-400" strokeWidth={2.25} />
                                        Criar Oportunidade
                                      </button>
                                    )}
                                {/* Tickets — escondido se módulo desabilitado */}
                                {hasTicketsModule && openTicket && !isTicketFinal && (
                                  <Link
                                    href={`/chamados/${openTicket.id}`}
                                    onClick={() => setShowActionsMenu(false)}
                                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-orange-400/90 hover:bg-orange-500/5 transition-colors text-left"
                                    title={openTicket.title}
                                  >
                                    <Ticket className="w-4 h-4 text-orange-400" strokeWidth={2.25} />
                                    <span className="truncate">
                                      Já tem chamado aberto · {openTicket.title.length > 22 ? openTicket.title.slice(0, 22) + "…" : openTicket.title}
                                    </span>
                                  </Link>
                                )}
                                {hasTicketsModule && (!openTicket || isTicketFinal) && (
                                  <button
                                    type="button"
                                    onClick={() => { setShowTicketForm(true); setShowConvertForm(false); setShowOportunidadeForm(false); setShowLinkProspect(false); setShowAddCompany(false); setShowActionsMenu(false); }}
                                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                                  >
                                    <Ticket className="w-4 h-4 text-orange-400" strokeWidth={2.25} />
                                    Abrir Chamado
                                  </button>
                                )}
                                {!selectedConv.phone.includes("@g.us") && (
                                  <button
                                    type="button"
                                    onClick={() => { setShowAddCompany(true); setShowConvertForm(false); setShowTicketForm(false); setShowOportunidadeForm(false); setShowLinkProspect(false); setShowActionsMenu(false); setAddContactForm({ companyId: "", companyName: "", contactName: "", role: "CONTACT" }); setCompanySearch(""); setCompanyResults([]); }}
                                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                                  >
                                    {selectedConv.companyContact?.company
                                      ? <><Building2 className="w-4 h-4 text-amber-400" strokeWidth={2.25} /> Mudar empresa</>
                                      : <><Star      className="w-4 h-4 text-amber-400 fill-amber-400/30" strokeWidth={2.25} /> É Cliente</>}
                                  </button>
                                )}
                                {hasCrmModule && (
                                  <button
                                    type="button"
                                    onClick={() => { setShowLinkProspect(true); setShowConvertForm(false); setShowTicketForm(false); setShowOportunidadeForm(false); setShowAddCompany(false); setShowActionsMenu(false); }}
                                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                                  >
                                    <Search className="w-4 h-4 text-cyan-400" strokeWidth={2.25} />
                                    Vincular Prospect
                                  </button>
                                )}
                              </div>
                            </div>
                              );
                            })()}

                            <div className="border-t border-[#1e2d45] my-1" />

                            {/* ── Mais opções ── */}
                            <div className="px-3 py-1.5">
                              <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-2">Mais</p>
                              <div className="space-y-0.5">
                                {/* Encaminhar / Transferir — antes ficava no
                                    header como botão "↗", agora vive aqui pra
                                    deixar o topo limpo. canTransfer recalcula
                                    o gate (não-fechada + setores/atendentes). */}
                                {(() => {
                                  const conv = selectedConv.conversation;
                                  const isClosed = conv?.status === "CLOSED";
                                  const canTransfer = !!conv && !isClosed && (scopedSetores.length + scopedAtendentes.length) > 0;
                                  if (!canTransfer) return null;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setShowTransferModal(true);
                                        setTransferSetorId(conv!.setorId ?? "");
                                        setTransferAssigneeId("");
                                        setTransferNote("");
                                        setShowActionsMenu(false);
                                      }}
                                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-violet-300 hover:bg-violet-500/10 hover:text-violet-200 transition-colors text-left"
                                    >
                                      <ArrowRightLeft className="w-4 h-4 text-violet-400" strokeWidth={2.25} />
                                      Encaminhar / Transferir
                                    </button>
                                  );
                                })()}
                                <button
                                  type="button"
                                  onClick={() => { setShowAiPanel(!showAiPanel); setShowActionsMenu(false); }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-emerald-400 hover:bg-emerald-500/10 hover:text-emerald-300 transition-colors text-left"
                                >
                                  <Bot className="w-4 h-4 text-emerald-400" strokeWidth={2.25} />
                                  Assistente IA
                                </button>
                                {/* Bloquear sincronização — esconde a conversa da caixa */}
                                <button
                                  type="button"
                                  onClick={() => handleToggleBlock(true)}
                                  disabled={togglingBlock}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-rose-300 hover:bg-rose-500/10 hover:text-rose-200 transition-colors text-left disabled:opacity-50"
                                  title="Some da caixa e para de sincronizar mensagens novas. Reversível em 'Bloqueadas'."
                                >
                                  <Ban className="w-4 h-4 text-rose-400" strokeWidth={2.25} />
                                  {togglingBlock ? "Bloqueando..." : "Não sincronizar (esconder)"}
                                </button>
                                {selectedConv.phone.includes("@g.us") && (
                                  <button
                                    type="button"
                                    onClick={() => { setShowGroupCompany(!showGroupCompany); setShowActionsMenu(false); setGroupCompanySearch(""); setGroupCompanyResults([]); setAssignGroupError(null); }}
                                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                                  >
                                    <Building2 className="w-4 h-4 text-amber-400" strokeWidth={2.25} />
                                    {selectedConv.companyContact?.company ? "Mudar cliente" : "Atribuir cliente"}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => { setShowMergePanel(!showMergePanel); setShowActionsMenu(false); setMergeSearch(""); setMergeResults([]); }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/5 hover:text-white transition-colors text-left"
                                >
                                  <Link2 className="w-4 h-4 text-indigo-400" strokeWidth={2.25} />
                                  Mesclar contato
                                </button>
                              </div>
                            </div>

                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* ── Respostas rápidas (⚡) — atalhos de mensagem padrão ── */}
                  <div className="relative flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => { setQuickReplySlash(""); setShowQuickReplies((v) => !v); }}
                      title="Respostas rápidas (ou digite / no campo)"
                      className={`px-3 rounded-xl border text-sm transition-colors ${
                        showQuickReplies
                          ? "bg-indigo-600 border-indigo-500 text-white"
                          : "bg-[#0f1623] border-[#1e2d45] text-slate-400 hover:text-white hover:border-indigo-500/40"
                      }`}
                      style={{ height: "42px" }}
                    >
                      <Zap className="w-4 h-4" strokeWidth={2.5} />
                    </button>
                    <QuickReplies
                      open={showQuickReplies}
                      onClose={() => { setShowQuickReplies(false); setQuickReplySlash(""); }}
                      initialQuery={quickReplySlash}
                      onInsert={insertQuickReply}
                      isAdmin={canManageGamification}
                      vars={{
                        nome: selectedConv.lead?.name ?? selectedConv.companyContact?.name ?? "",
                        primeiroNome: (selectedConv.lead?.name ?? selectedConv.companyContact?.name ?? "").split(" ")[0] ?? "",
                        atendente: userName ?? "",
                      }}
                    />
                  </div>

                  {/* Input file invisível — disparado pelo botão 📎 */}
                  <input
                    ref={mediaInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,.pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.odt,.ods,.txt,.zip,.rar,.7z,application/pdf"
                    className="hidden"
                    onChange={(e) => handlePickMedia(e.target.files?.[0] ?? null)}
                  />
                  {/* Botão 📎 — anexar imagem */}
                  <button
                    type="button"
                    onClick={() => mediaInputRef.current?.click()}
                    disabled={sendingReply || !!pendingMedia}
                    title={pendingMedia ? "Remova o anexo atual antes de anexar outro" : "Anexar imagem ou documento (PDF, planilha, zip)"}
                    className="px-3 rounded-xl bg-[#0f1623] border border-[#1e2d45] text-slate-400 text-sm hover:text-white hover:border-indigo-500/40 disabled:opacity-40 transition-colors flex-shrink-0"
                    style={{ height: "42px" }}
                  >
                    📎
                  </button>
                  <div className="flex-1 relative max-md:order-first max-md:basis-full">
                    <textarea
                      ref={replyTextareaRef}
                      value={replyText}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReplyText(val);
                        // Auto-expand: reset height then set to scrollHeight
                        e.target.style.height = "auto";
                        e.target.style.height = Math.min(e.target.scrollHeight, 160) + "px";
                        // Atalho "/" no início → abre respostas rápidas filtrado
                        const m = val.match(/^\/(\S*)$/);
                        if (m) { setQuickReplySlash(m[1]); setShowQuickReplies(true); }
                        else if (quickReplySlash) { setShowQuickReplies(false); setQuickReplySlash(""); }
                      }}
                      onPaste={(e) => {
                        // Aceita print de tela colado direto (Ctrl+V) — ignora texto puro
                        const items = e.clipboardData?.items;
                        if (!items) return;
                        for (const item of Array.from(items)) {
                          if (item.kind === "file" && item.type.startsWith("image/")) {
                            const file = item.getAsFile();
                            if (file) {
                              e.preventDefault();
                              handlePickMedia(file);
                              return;
                            }
                          }
                        }
                      }}
                      onKeyDown={(e) => {
                        // Enquanto o "/" está ativo (campo = só "/atalho"), o Enter
                        // não envia — evita mandar "/bomdia" literal. Fecha com Esc.
                        const slashTrigger = showQuickReplies && /^\/\S*$/.test(replyText.trim());
                        if (e.key === "Escape" && showQuickReplies) {
                          setShowQuickReplies(false); setQuickReplySlash("");
                          return;
                        }
                        if (e.key === "Enter" && !e.ctrlKey && !e.shiftKey) {
                          e.preventDefault();
                          if (slashTrigger) return; // deixa o usuário escolher na lista
                          if ((replyText.trim() || pendingMedia) && !sendingReply) handleReply(e as any);
                        }
                        // Ctrl+Enter ou Shift+Enter → quebra de linha (comportamento default do textarea)
                      }}
                      placeholder={
                        pendingMedia
                          ? "Adicione uma legenda (opcional)..."
                          : isMobile
                          // No celular o campo é estreito: a dica de teclado
                          // quebrava em 2 linhas e ficava cortada.
                          ? (currentSendInstance ? `Via ${instDisplay(currentSendInstance.instanceName)}...` : "Mensagem...")
                          : currentSendInstance
                          ? `Escreva via ${instDisplay(currentSendInstance.instanceName)}... (Enter envia)`
                          : "Digite uma mensagem... (Enter envia · Ctrl+Enter nova linha)"
                      }
                      disabled={sendingReply}
                      rows={1}
                      className="w-full bg-[#0f1623] border border-[#1e2d45] rounded-xl px-4 py-2.5 pr-10 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500 disabled:opacity-50 resize-none overflow-y-auto"
                      style={{ minHeight: "42px", maxHeight: "160px" }}
                    />
                    {/* Menção (@) é feita clicando no participante na lista do topo
                        (evita poluir o compositor com mais um botão). */}
                    {/* Botão emoji dentro do campo */}
                    <button
                      type="button"
                      onClick={() => setShowEmojiPicker((v) => !v)}
                      className={`absolute right-2.5 bottom-2.5 text-base transition-colors ${showEmojiPicker ? "text-yellow-400" : "text-slate-600 hover:text-slate-300"}`}
                      title="Emojis"
                    >
                      😊
                    </button>
                  </div>
                  {/* Agendar mensagem (texto/imagem/sequência) — leva o que está no compositor */}
                  <button
                    type="button"
                    onClick={() => { setScheduleNotice(null); setShowScheduleModal(true); }}
                    disabled={sendingReply || !currentSendInstance}
                    title="Agendar mensagem para data e hora"
                    className="px-3 rounded-xl bg-[#0f1623] border border-[#1e2d45] text-slate-400 hover:text-white hover:border-indigo-500/40 disabled:opacity-40 transition-colors flex-shrink-0 flex items-center justify-center"
                    style={{ height: "42px" }}
                  >
                    <Clock className="w-4 h-4" strokeWidth={2.5} />
                  </button>
                  {/* Gravar mensagem de voz — ativo cobre a linha do compositor */}
                  <AudioRecorder
                    disabled={sendingReply || !!pendingMedia}
                    onSend={handleSendAudio}
                    onError={(m) => setReplyError(m)}
                  />
                  <button
                    type="submit"
                    disabled={sendingReply || (!replyText.trim() && !pendingMedia)}
                    className="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-500 disabled:opacity-40 transition-colors flex-shrink-0"
                    style={{ height: "42px" }}
                  >
                    {sendingReply ? "..." : "↑"}
                  </button>
                </form>
                <div className="flex items-center justify-between mt-1 gap-3">
                  <p className="hidden md:block text-slate-700 text-[10px]">Enter envia · Ctrl+Enter quebra linha</p>
                  {userSignature && (
                    <label className="flex items-center gap-1.5 cursor-pointer select-none group" title={`Anexa "-- _${userSignature}_" (itálico) no fim`}>
                      <input
                        type="checkbox"
                        checked={includeSignature}
                        onChange={(e) => setIncludeSignature(e.target.checked)}
                        className="w-3 h-3 rounded accent-indigo-500"
                      />
                      <span className={`text-[10px] transition-colors ${includeSignature ? "text-indigo-400" : "text-slate-600 group-hover:text-slate-400"}`}>
                        Assinar como {userSignature}
                      </span>
                    </label>
                  )}
                </div>
              </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Modal de conversas bloqueadas (escondidas) — desbloquear */}
      {showBlockedModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/70" onClick={() => setShowBlockedModal(false)} />
          <div className="relative bg-[#0c1220] border border-[#1e2d45] rounded-2xl w-full max-w-md mx-4 shadow-2xl max-h-[80vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#1e2d45] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Ban className="w-4 h-4 text-rose-400" strokeWidth={2.5} />
                <span className="text-sm font-semibold text-white">Conversas bloqueadas</span>
              </div>
              <button onClick={() => setShowBlockedModal(false)} className="text-slate-500 hover:text-white text-lg">×</button>
            </div>
            <div className="px-5 py-3 overflow-y-auto">
              <p className="text-slate-500 text-[11px] mb-3">
                Estão escondidas da caixa e não sincronizam. Desbloquear traz de volta e volta a receber mensagens novas.
              </p>
              {loadingBlocked && <p className="text-slate-600 text-xs py-4 text-center">Carregando...</p>}
              {!loadingBlocked && blockedConvs.length === 0 && (
                <p className="text-slate-600 text-xs py-4 text-center">Nenhuma conversa bloqueada.</p>
              )}
              <div className="space-y-1.5">
                {blockedConvs.map((c) => {
                  const nome = c.lead?.name ?? c.companyContact?.name ?? formatPhone(c.phone);
                  return (
                    <div key={c.conversation?.id ?? c.phone} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0f1623] border border-[#1e2d45]">
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-slate-200 font-medium truncate">{nome}</p>
                        <p className="text-[10px] text-slate-600 truncate">{c.lastMsg?.body ?? ""}</p>
                      </div>
                      <button
                        onClick={() => handleUnblockFromModal(c.conversation?.id)}
                        disabled={!c.conversation?.id}
                        className="text-[11px] font-semibold text-emerald-300 hover:text-emerald-200 px-2 py-1 rounded-lg hover:bg-emerald-500/10 transition-colors flex-shrink-0 disabled:opacity-40"
                      >
                        Desbloquear
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal: instâncias visíveis na visão global (super admin) */}
      {showVisibleInstModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/70" onClick={() => setShowVisibleInstModal(false)} />
          <div className="relative bg-[#0c1220] border border-[#1e2d45] rounded-2xl w-full max-w-lg mx-4 shadow-2xl max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#1e2d45] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Eye className="w-4 h-4 text-indigo-400" strokeWidth={2.5} />
                <span className="text-sm font-semibold text-white">Instâncias visíveis</span>
              </div>
              <button onClick={() => setShowVisibleInstModal(false)} className="text-slate-500 hover:text-white text-lg">×</button>
            </div>
            <div className="px-5 py-3 overflow-y-auto flex-1">
              <p className="text-slate-500 text-[11px] mb-3">
                Marque quais instâncias entram na sua visão global do WhatsApp. Desmarcadas somem da lista
                e da busca (só pra sua conta de super admin — impersonando um cliente você vê tudo dele).
              </p>
              {loadingVisibleInst && <p className="text-slate-600 text-xs py-4 text-center">Carregando...</p>}
              {!loadingVisibleInst && visibleInstList.length === 0 && (
                <p className="text-slate-600 text-xs py-4 text-center">Nenhuma instância cadastrada.</p>
              )}
              {!loadingVisibleInst && visibleInstList.length > 0 && (
                <div className="flex items-center gap-3 mb-3 text-[11px]">
                  <button onClick={() => setVisibleInstList((l) => l.map((i) => ({ ...i, hidden: false })))} className="text-indigo-300 hover:text-indigo-200">Marcar todas</button>
                  <button onClick={() => setVisibleInstList((l) => l.map((i) => ({ ...i, hidden: true })))} className="text-slate-500 hover:text-slate-300">Desmarcar todas</button>
                </div>
              )}
              <div className="space-y-3">
                {Object.entries(
                  visibleInstList.reduce<Record<string, VisibleInst[]>>((acc, i) => {
                    const k = i.company?.name ?? "Sem empresa";
                    (acc[k] ??= []).push(i);
                    return acc;
                  }, {})
                ).map(([companyName, list]) => (
                  <div key={companyName}>
                    <p className="text-slate-600 text-[9px] font-semibold uppercase tracking-widest mb-1.5">{companyName}</p>
                    <div className="space-y-1">
                      {list.map((inst) => (
                        <label key={inst.id} className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-[#0f1623] border border-[#1e2d45] cursor-pointer hover:border-indigo-500/40">
                          <input
                            type="checkbox"
                            checked={!inst.hidden}
                            onChange={(e) => setVisibleInstList((l) => l.map((i) => i.id === inst.id ? { ...i, hidden: !e.target.checked } : i))}
                            className="accent-indigo-500"
                          />
                          <div className="flex-1 min-w-0">
                            <p className={`text-xs font-medium truncate ${inst.hidden ? "text-slate-500" : "text-slate-200"}`}>{inst.label ?? inst.instanceName}</p>
                            <p className="text-[10px] text-slate-600 truncate">{inst.phone ?? inst.instanceName}</p>
                          </div>
                          <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${inst.status === "CONNECTED" ? "bg-emerald-400" : "bg-slate-600"}`} />
                          {inst.hidden && <EyeOff className="w-3.5 h-3.5 text-slate-600" />}
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="px-5 py-3 border-t border-[#1e2d45] flex items-center justify-end gap-2">
              <button onClick={() => setShowVisibleInstModal(false)} className="text-[11px] text-slate-500 hover:text-slate-300 px-3 py-1.5">Cancelar</button>
              <button
                onClick={saveVisibleInstances}
                disabled={savingVisibleInst || loadingVisibleInst}
                className="text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg disabled:opacity-50"
              >
                {savingVisibleInst ? "Salvando..." : "Salvar e recarregar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Transferência (Sprint 4) — para atendente OU setor */}
      {showTransferModal && selectedConv?.conversation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/70" onClick={() => setShowTransferModal(false)} />
          <div className="relative bg-[#0c1220] border border-[#1e2d45] rounded-2xl w-full max-w-md mx-4 shadow-2xl">
            <div className="px-6 py-4 border-b border-[#1e2d45] flex items-center justify-between">
              <div>
                <h2 className="text-white font-bold text-base">Transferir conversa</h2>
                <p className="text-slate-500 text-xs mt-0.5">Encaminhe para outro atendente ou troque de setor</p>
              </div>
              <button onClick={() => setShowTransferModal(false)} className="text-slate-500 hover:text-white text-2xl leading-none">×</button>
            </div>

            <div className="p-6 space-y-4">
              {/* Dois selectors em conjunto: dá pra escolher só setor, só
                  atendente, ou os dois juntos. Quando manda os dois, o
                  atendente fica responsável MAS a conversa também aparece
                  pra todos do setor pegarem. */}
              <div>
                <label className="block text-slate-400 text-xs font-medium mb-1.5">Setor</label>
                <select
                  value={transferSetorId}
                  onChange={(e) => setTransferSetorId(e.target.value)}
                  className="w-full bg-[#080b12] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="">— Manter setor atual —</option>
                  {scopedSetores.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-slate-400 text-xs font-medium mb-1.5">Atendente</label>
                <select
                  value={transferAssigneeId}
                  onChange={(e) => setTransferAssigneeId(e.target.value)}
                  className="w-full bg-[#080b12] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="">— Deixar aberto no setor —</option>
                  {scopedAtendentes
                    .filter((u) => u.id !== selectedConv.conversation?.assigneeId)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} {u.role === "ADMIN" ? "(Admin)" : ""}
                      </option>
                    ))}
                </select>
                <p className="text-slate-600 text-[10px] mt-1">
                  {transferAssigneeId
                    ? <>Conversa vira <strong className="text-yellow-400">Em atendimento</strong> com este responsável{transferSetorId ? ", visível para o setor escolhido." : ", no setor atual."}</>
                    : transferSetorId
                    ? <>Sem atendente fixo — qualquer um do setor pega.</>
                    : <>Escolha pelo menos um (setor ou atendente).</>}
                </p>
              </div>

              <div>
                <label className="block text-slate-400 text-xs font-medium mb-1.5">Nota interna (opcional)</label>
                <textarea
                  value={transferNote}
                  onChange={(e) => setTransferNote(e.target.value)}
                  rows={3}
                  placeholder="Ex: cliente já recebeu orçamento, agora quer revisar boleto"
                  className="w-full bg-[#080b12] border border-[#1e2d45] rounded-lg px-3 py-2 text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500 resize-none"
                />
                <p className="text-slate-600 text-[10px] mt-1">Visível apenas internamente — não é enviada ao cliente.</p>
              </div>

              <div className="flex gap-2 pt-1">
                <button
                  onClick={handleTransfer}
                  disabled={transferring || (!transferAssigneeId && !transferSetorId)}
                  className="flex-1 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-medium disabled:opacity-50 transition-colors"
                >
                  {transferring ? "Transferindo..." : "Transferir"}
                </button>
                <button
                  onClick={() => setShowTransferModal(false)}
                  className="px-4 py-2 rounded-lg bg-[#161f30] border border-[#1e2d45] text-slate-400 hover:text-white text-sm transition-colors"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
