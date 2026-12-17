import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { clientComments } from "@/lib/checklist";
import { appBaseUrl, pieceFileIds, pieceLinks, embedOf, linkItemId, pendingTexts, textItemId, readPicks } from "@/lib/approval";
import { fileVisibleToClient } from "@/lib/client-task-files";
import { driveEnabled, driveGet, parseDriveId } from "@/lib/google-drive";
import { getObjectBuffer, presignDownload, MEDIA_TTL_SEC } from "@/lib/storage/s3";
import { clientePendencias } from "@/lib/client-pendencias";
import { adjustmentView, ADJ_SELECT } from "@/lib/approval-adjustments";
import AprovarClient, { type ApprovalFile } from "./AprovarClient";

export const dynamic = "force-dynamic";

// Teto só contra arquivo absurdo (log, dump) — matéria de blog tem 10–40 KB.
// NUNCA corta: acima disso o slide oferece o arquivo inteiro em "Abrir arquivo".
const MAX_TEXT_BYTES = 2_000_000;

/** .md/.markdown → "md"; .txt/text/plain → "txt". O navegador nem sempre manda o mime do .md. */
function textKindOf(fileName: string, mimeType: string): "md" | "txt" | null {
  if (/\.(md|markdown)$/i.test(fileName) || /markdown/i.test(mimeType)) return "md";
  if (/\.txt$/i.test(fileName) || /^text\/plain/i.test(mimeType)) return "txt";
  return null;
}

async function load(token: string) {
  const task = await prisma.projectTask.findUnique({
    where: { approvalToken: token },
    select: {
      id: true, projectId: true, title: true, description: true, status: true, comments: true, dueDate: true, originalDueDate: true,
      approvalText: true, approvalRound: true, approvalCommentAt: true, approvalFileIds: true, approvalLinks: true, approvalSentAt: true, approvedAt: true, approvedByName: true, approvalPicks: true,
      project: {
        select: {
          name: true, publicToken: true, clientCompanyId: true, clientCompany: { select: { name: true } },
          // Agência dona do projeto: a tela veste a identidade dela.
          setor: { select: { companyId: true, company: { select: { name: true, tradeName: true, logoUrl: true, brandColor: true } } } },
        },
      },
    },
  });
  if (!task) return null;

  const comments = clientComments(task.comments);
  const version = comments.find((c) => c.at === task.approvalCommentAt && c.by !== "client") ?? null;

  // Peça: na 1ª rodada, todos os arquivos visíveis da tarefa (montado na hora,
  // então arquivo que a equipe sobe depois já aparece). Da 2ª em diante, a
  // lista guardada no envio — pra versão anterior não voltar misturada.
  const ids = await pieceFileIds(task);
  const objs = ids.length
    ? await prisma.storageObject.findMany({
        where:  { id: { in: ids }, projectTaskId: task.id, status: "READY" },
        select: { id: true, fileName: true, mimeType: true, key: true, size: true, driveLinked: true },
      })
    : [];
  const byId = new Map(objs.map((o) => [o.id, o]));
  const meta = new Map((version?.attachments ?? []).map((a) => [a.id, a]));
  // Anexos da equipe por id — "rep" liga a versão nova à que voltou com ajuste.
  const teamAtt = new Map(comments.filter((c) => c.by !== "client").flatMap((c) => c.attachments ?? []).map((a) => [a.id, a]));
  // Status de cada arte: o que a equipe marcou em QUALQUER andamento (ex.:
  // "Alteração" num anexo do "Trazido do ClickUp") vale, não só o do envio.
  // Pedido de alteração/reprovada ganha de aprovada, que ganha de aguardando.
  const RANK: Record<string, number> = { alteracao: 4, reprovada: 4, aprovada: 3, aguardando: 2, nova: 1 };
  const markOf = new Map<string, { status: string; note: string | null }>();
  for (const c of comments) {
    if (c.by === "client") continue;
    for (const a of c.attachments ?? []) {
      if (!a.status) continue;
      const cur = markOf.get(a.id);
      if (!cur || (RANK[a.status] ?? 0) >= (RANK[cur.status] ?? 0)) markOf.set(a.id, { status: a.status, note: a.note ?? cur?.note ?? null });
    }
  }
  // Arquivos que ainda existem: a versão anterior pode ter sido apagada
  // (ex.: cópia duplicada do ClickUp) — aí o "Antes" usa a arte de mesmo nome
  // sem o sufixo de versão ("... v2.png" → "....png"), se ela existir.
  const alive = new Set((await prisma.storageObject.findMany({
    where: { projectTaskId: task.id, status: "READY" }, select: { id: true },
  })).map((o) => o.id));
  const baseName = (n: string) => n.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[\s_-]*v\d+$/i, "").replace(/[\s_-]+/g, " ").trim().toLowerCase();
  const prevOf = (id: string): ApprovalFile["prev"] => {
    const me = teamAtt.get(id);
    const rep = me?.rep;
    let old = rep ? teamAtt.get(rep) : undefined;
    if (rep && (!old || !alive.has(old.id)) && me) {
      const b = baseName(me.fileName);
      old = [...teamAtt.values()].find((a) => a.id !== id && alive.has(a.id) && !a.rep && baseName(a.fileName) === b);
    }
    return old && alive.has(old.id) && fileVisibleToClient(task.comments, old.id)
      ? { id: old.id, fileName: old.fileName, mimeType: old.mimeType, note: old.note ?? null }
      : undefined;
  };
  const filesAll: ApprovalFile[] = await Promise.all(ids
    .filter((id) => byId.has(id) && fileVisibleToClient(task.comments, id))
    .map(async (id) => {
      const o = byId.get(id)!;
      const f: ApprovalFile = { id, fileName: o.fileName, mimeType: o.mimeType, status: markOf.get(id)?.status ?? meta.get(id)?.status ?? null, note: markOf.get(id)?.note ?? meta.get(id)?.note ?? null, prev: prevOf(id) };
      // Vídeo: o player recebe o endereço FINAL e fixo. Pela rota com redirect,
      // cada pedaço buscado (ao arrastar a barra de tempo) ganhava um link novo
      // e o Chrome parava de tocar. 3 h de validade cobrem a sessão.
      // Original no Drive: toca pela rota do link (repassa do Drive, com Range).
      if (o.driveLinked && /^(video|audio)\//i.test(o.mimeType)) {
        f.src = `/api/aprovar/${token}/arquivo/${o.id}`;
      } else if (/^(video|audio)\//i.test(o.mimeType)) {
        try { f.src = await presignDownload(o.key, o.fileName, { ttlSec: MEDIA_TTL_SEC }); } catch { /* cai na rota */ }
      }
      // Matéria de blog / texto (.md, .txt): lê o conteúdo INTEIRO pra ler no
      // próprio link, sem baixar.
      const kind = textKindOf(o.fileName, o.mimeType);
      if (kind && !o.driveLinked && (o.size ?? 0) <= MAX_TEXT_BYTES) {
        try {
          const buf = await getObjectBuffer(o.key);
          if (buf.length <= MAX_TEXT_BYTES) {
            // .txt do Bloco de Notas antigo vem em Latin-1: em UTF-8 os acentos
            // virariam "�". Se aparecer caractere inválido, relê como Latin-1.
            const utf = buf.toString("utf8");
            f.text = (utf.includes("\uFFFD") ? buf.toString("latin1") : utf).replace(/^\uFEFF/, "");
            f.textKind = kind;
          }
        } catch { /* sem conteúdo: cai no "Abrir arquivo", com o arquivo inteiro */ }
      }
      return f;
    }));
  // A versão anterior aparece no "Antes" da nova — não como slide separado.
  const asPrev = new Set(filesAll.flatMap((f) => (f.prev ? [f.prev.id] : [])));
  const files = filesAll.filter((f) => !asPrev.has(f.id));

  // Links da peça (pasta do Drive, Canva…): seção LINKS da tarefa + links
  // dos andamentos visíveis. Só http(s), sem repetir.
  const mats = await prisma.projectMaterial.findMany({
    where:   { taskId: task.id, kind: "LINK", visibleToClient: true, url: { not: null } },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    select:  { title: true, url: true },
  });
  const seen = new Set<string>();
  const links = [
    ...mats.map((m) => ({ url: m.url!, title: m.title })),
    ...comments.filter((c) => c.by !== "client").flatMap((c) => c.links ?? []).map((l) => ({ url: l.url, title: l.title ?? "" })),
  ].filter((l) => /^https?:\/\//i.test(l.url) && !seen.has(l.url) && !!seen.add(l.url));

  // Vídeos por link (Drive/YouTube) da peça: viram slides com o player do
  // próprio Google no carrossel — e saem da lista de links pra não repetir.
  const videoLinks = await pieceLinks(task);
  const emPeca = new Set(videoLinks.map((l) => embedOf(l.url)!.embed));
  for (const l of videoLinks) {
    const e = embedOf(l.url)!;
    // Vídeo do Drive que a conta do GoHub enxerga: toca pelo nosso servidor,
    // sem o cliente precisar de acesso ao arquivo. Senão, player do Google.
    let stream: string | undefined;
    let streamType: string | undefined;
    const driveId = e.kind === "drive" ? parseDriveId(l.url) : null;
    if (driveId && driveEnabled()) {
      const meta = await driveGet(driveId).catch(() => null);
      // Atalho do Drive (id diferente) fica no player do Google.
      if (meta && meta.id === driveId && /^(video|image)\//.test(meta.mimeType)) {
        stream = `/api/aprovar/${token}/drive/${driveId}`;
        streamType = meta.mimeType;
      }
    }
    files.push({
      id: linkItemId(l.url),
      fileName: l.title?.trim() || (e.kind === "youtube" ? "Vídeo (YouTube)" : streamType?.startsWith("image/") ? "Imagem (Google Drive)" : "Vídeo (Google Drive)"),
      mimeType: "application/x-embed",
      status: null, note: null,
      embed: e.embed, href: l.url, stream, streamType,
    });
  }
  const linksSemPeca = links.filter((l) => { const e = embedOf(l.url); return !e || !emPeca.has(e.embed); });

  // Linha do tempo da peça, em ordem: cada envio de versão (com as artes que
  // foram), as mensagens da equipe (com anexos) e os retornos do cliente.
  // Cada item leva a versão em que aconteceu. Textos em destaque (📌) sobem
  // pro bloco "Para aprovar" e não repetem aqui; o eco "[Cliente]" já saiu em
  // clientComments. Nota que não deve aparecer → 🔒 na tarefa.
  const sends = await prisma.projectTaskEvent.findMany({
    where:   { taskId: task.id, type: "APPROVAL_SENT" },
    orderBy: { createdAt: "asc" },
    select:  { createdAt: true, toText: true, fromText: true },
  });
  const roundOf = (s: { toText: string | null }, fallback: number) =>
    Number(/Rodada (\d+)/.exec(s.toText ?? "")?.[1]) || fallback;
  const roundAt = (iso: string) => {
    const t = new Date(iso).getTime();
    let r = 0;
    for (const s of sends) {
      if (s.createdAt.getTime() > t) break;
      r = roundOf(s, r + 1);
    }
    return r || null;
  };

  // Só miniatura de arquivo que existe e o cliente pode ver.
  const ready = await prisma.storageObject.findMany({
    where:  { projectTaskId: task.id, status: "READY" },
    select: { id: true, fileName: true, mimeType: true },
  });
  const readyById = new Map(ready.map((o) => [o.id, o]));
  const thumbs = (ids: string[]) =>
    ids
      .filter((id) => readyById.has(id) && fileVisibleToClient(task.comments, id))
      .map((id) => readyById.get(id)!)
      .sort((x, y) => x.fileName.localeCompare(y.fileName, "pt-BR", { numeric: true }));

  type Item = {
    kind: "sent" | "team" | "approve" | "adjust" | "note" | "due" | "done" | "pick";
    text: string; who: string | null; at: string; round: number | null;
    files: { id: string; fileName: string; mimeType: string }[];
  };
  const items: Item[] = [];
  const roundsShown = new Set<number>();
  sends.forEach((s, i) => {
    const r = roundOf(s, i + 1);
    if (roundsShown.has(r)) return; // reenvio da mesma versão não repete
    roundsShown.add(r);
    items.push({
      kind: "sent", text: "", who: null, at: s.createdAt.toISOString(), round: r,
      files: thumbs((s.fromText ?? "").split(",").filter(Boolean)),
    });
  });
  // Arquivos que já aparecem num "Enviada pra aprovação": o andamento só de
  // anexo (sem texto) com eles não repete as mesmas miniaturas.
  const sentIds = new Set(items.flatMap((it) => it.files.map((f) => f.id)));
  for (const c of comments) {
    if (c.hl) continue;
    const client = c.by === "client";
    const all = client ? [] : thumbs((c.attachments ?? []).map((x) => x.id));
    // Mesmas artes de um envio: o texto fica, as miniaturas não repetem.
    const files = all.every((f) => sentIds.has(f.id)) ? [] : all;
    if (!c.text?.trim() && !files.length) continue;
    items.push({
      kind: !client ? "team"
        : c.text.startsWith("✓ Aprovado") ? "approve"
        : c.text.startsWith("✎ Ajuste pedido") ? "adjust"
        : "note",
      text: client ? c.text.replace(/^(✓ Aprovado|✎ Ajuste pedido) por [^\n]+\n?/, "").trim() : c.text,
      who:  client ? (/^(?:✓ Aprovado|✎ Ajuste pedido) por ([^\n]+)/.exec(c.text)?.[1] ?? null) : null,
      at:   c.at,
      round: roundAt(c.at),
      files,
    });
  }
  // Marcos que não são conversa: previsão de entrega que mudou (depois do 1º
  // envio), item aprovado um a um e ajuste que a equipe marcou como feito.
  const dia = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }) : "";
  const firstSend = sends[0]?.createdAt.getTime() ?? Infinity;
  const marcos = await prisma.projectTaskEvent.findMany({
    where:   { taskId: task.id, type: { in: ["DUE_ADJUST", "DUE", "ITEM_APPROVED"] } },
    orderBy: { createdAt: "asc" },
    take:    100,
    select:  { type: true, fromText: true, toText: true, authorName: true, createdAt: true },
  });
  for (const e of marcos) {
    const at = e.createdAt.toISOString();
    if (e.type === "ITEM_APPROVED") {
      const [label, nome] = (e.toText ?? "").split("|");
      items.push({ kind: "pick", text: label, who: nome || e.authorName, at, round: roundAt(at), files: thumbs(e.fromText ? [e.fromText] : []) });
    } else if (e.createdAt.getTime() >= firstSend && e.fromText && e.toText) {
      const [novo, n] = e.toText.split("|");
      const motivo = e.type === "DUE_ADJUST" ? ` · por causa ${Number(n) === 1 ? "do ajuste pedido" : `dos ${n} ajustes pedidos`}` : "";
      items.push({ kind: "due", text: `${dia(e.fromText.length === 10 ? `${e.fromText}T15:00:00Z` : e.fromText)} → ${dia(novo.length === 10 ? `${novo}T15:00:00Z` : novo)}${motivo}`, who: null, at, round: roundAt(at), files: [] });
    }
  }
  const feitos = await prisma.projectTaskAdjustment.findMany({
    where:   { taskId: task.id, doneAt: { not: null } },
    orderBy: { doneAt: "asc" },
    take:    100,
    select:  { fileLabel: true, doneAt: true },
  });
  const porMinuto = new Map<string, string[]>();
  for (const a of feitos) {
    const k = a.doneAt!.toISOString().slice(0, 16);
    porMinuto.set(k, [...(porMinuto.get(k) ?? []), a.fileLabel ?? "peça toda"]);
  }
  for (const [k, labels] of porMinuto) {
    const at = `${k}:00.000Z`;
    items.push({ kind: "done", text: [...new Set(labels)].join(", "), who: null, at, round: roundAt(at), files: [] });
  }

  items.sort((x, y) => new Date(x.at).getTime() - new Date(y.at).getTime());
  const history = items.slice(-40);

  // Bloco "Para aprovar": textos que a equipe destacou (legenda, roteiro…).
  // Cada texto é um item: o pendente ganha "Texto N" (mesmo rótulo do ajuste),
  // o já aprovado aparece marcado e não pede nada de novo.
  const pendTxt = pendingTexts(task.comments).map((c) => c.at);
  const highlights = comments
    .filter((c) => c.by !== "client" && c.hl && c.text?.trim())
    .map((c) => {
      const n = pendTxt.indexOf(c.at);
      return {
        id: textItemId(c.at), text: c.text, at: c.at,
        status: c.hs ?? null, note: c.hn ?? null,
        label: n >= 0 ? `Texto ${n + 1}` : null,
      };
    });

  // Da 2ª rodada em diante: o que o cliente (ou a equipe por ele) marcou como
  // alteração/reprovada nas versões anteriores, com o pedido — pra ele conferir
  // se o ajuste atendeu antes de aprovar a versão nova.
  // Arte que já tem versão nova no carrossel aparece lá (Antes/Agora), não aqui.
  const current = new Set([...files.map((f) => f.id), ...files.flatMap((f) => (f.prev ? [f.prev.id] : []))]);
  const seenPrev = new Set<string>();
  // Rodada só de texto (legenda depois das fotos) não traz fotos velhas de volta.
  const previous: ApprovalFile[] = task.approvalRound > 1 && files.length > 0
    ? comments
        .filter((c) => c.by !== "client")
        .flatMap((c) => c.attachments ?? [])
        .filter((a) => (a.status === "alteracao" || a.status === "reprovada") && !current.has(a.id) && alive.has(a.id)
          && fileVisibleToClient(task.comments, a.id) && !seenPrev.has(a.id) && !!seenPrev.add(a.id))
        .map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, status: a.status ?? null, note: a.note ?? null }))
        .sort((x, y) => x.fileName.localeCompare(y.fileName, "pt-BR", { numeric: true }))
    : [];

  // Ajustes desta rodada (anotados e enviados) e os da versão anterior — o
  // cliente confere na versão nova o que pediu e o que a equipe já fez.
  const adjRows = task.approvalRound > 0
    ? await prisma.projectTaskAdjustment.findMany({
        where:   { taskId: task.id, round: { in: [task.approvalRound, task.approvalRound - 1] } },
        orderBy: { createdAt: "asc" },
        select:  ADJ_SELECT,
      })
    : [];
  const adjustments = adjRows.filter((a) => a.round === task.approvalRound).map(adjustmentView);
  const previousAdjustments = adjRows.filter((a) => a.round === task.approvalRound - 1 && a.sentAt).map(adjustmentView);

  // Artes aprovadas em versões anteriores (não voltam no carrossel) — a aba
  // "O que mudou" mostra que já estão fechadas.
  const approvedBefore = task.approvalRound > 1
    ? comments
        .filter((c) => c.by !== "client")
        .flatMap((c) => c.attachments ?? [])
        .filter((a) => a.status === "aprovada" && !current.has(a.id) && alive.has(a.id) && fileVisibleToClient(task.comments, a.id))
        .filter((a, i, arr) => arr.findIndex((x) => x.id === a.id) === i)
        .map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType }))
        .sort((x, y) => x.fileName.localeCompare(y.fileName, "pt-BR", { numeric: true }))
    : [];

  return {
    task, files, links: linksSemPeca, history, highlights, previous, versionText: version?.text ?? "", adjustments, previousAdjustments,
    approvedBefore, picks: readPicks(task.approvalPicks),
  };
}

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const data = await load(token);
  if (!data) return { title: "Aprovação", robots: { index: false, follow: false } };
  const firstImage = data.files.find((f) => f.mimeType.startsWith("image/"));
  const base = appBaseUrl();
  return {
    title: `Aprovação · ${data.task.title}`,
    description: data.task.project.clientCompany?.name
      ? `Peça de ${data.task.project.clientCompany.name} esperando sua aprovação.`
      : "Peça esperando sua aprovação.",
    robots: { index: false, follow: false },
    // Prévia da arte no próprio WhatsApp (o robô segue o redirect do arquivo).
    ...(firstImage && base
      ? { openGraph: { images: [`${base}/api/aprovar/${token}/arquivo/${firstImage.id}`] } }
      : {}),
  };
}

export default async function AprovarPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const data = await load(token);

  if (!data) {
    return (
      <div style={{ minHeight: "100vh", background: "#06070C", color: "#727A8C", display: "grid", placeItems: "center", fontFamily: "system-ui,sans-serif", fontSize: 14, padding: 16, textAlign: "center" }}>
        Link inválido ou expirado. Fale com a agência pelo grupo.
      </div>
    );
  }

  const { task, files, links, history, highlights, previous, versionText, adjustments, previousAdjustments, approvedBefore, picks } = data;

  // Alerta de "tem mais coisa esperando você": as OUTRAS peças em aprovação
  // (esta não entra) e os chamados dele em aberto.
  const pendencias = await clientePendencias({
    agencyCompanyId: task.project.setor.companyId,
    clientCompanyId: task.project.clientCompanyId,
    exceto:          { taskId: task.id },
  });

  return (
    <AprovarClient
      token={token}
      title={task.title}
      // O que foi ENVIADO, não o descritivo de agora (pode ter sido editado depois).
      description={task.approvalText ?? task.description}
      // Prints colados no descritivo: liberados pelo próprio token de aprovação.
      mediaBase={`/api/projetos/${task.projectId}/materiais/__ID__/media?a=${encodeURIComponent(token)}`}
      clientName={task.project.clientCompany?.name ?? null}
      projectName={task.project.name}
      panelToken={task.project.publicToken}
      // Aprovada e já seguindo o fluxo (ex.: "Aprovada → agendar"): pro cliente
      // continua "aprovada" — o resto do fluxo é trabalho interno.
      status={task.approvedAt && task.status !== "AGUARDANDO_CLIENTE" ? "APROVADO" : task.status}
      round={task.approvalRound}
      sentAt={task.approvalSentAt?.toISOString() ?? null}
      dueDate={task.dueDate?.toISOString() ?? null}
      originalDueDate={task.originalDueDate?.toISOString() ?? null}
      approvedAt={task.approvedAt?.toISOString() ?? null}
      approvedByName={task.approvedByName}
      versionText={versionText}
      files={files}
      previous={previous}
      links={links}
      brand={{
        name:    task.project.setor.company.tradeName || task.project.setor.company.name,
        logoUrl: task.project.setor.company.logoUrl,
        color:   task.project.setor.company.brandColor,
      }}
      history={history}
      highlights={highlights}
      pendencias={pendencias}
      adjustments={adjustments}
      previousAdjustments={previousAdjustments}
      approvedBefore={approvedBefore}
      picks={picks}
    />
  );
}
