import { randomUUID } from "crypto";
import { prisma } from "./prisma";
import { Prisma } from "@/generated/prisma";
import { readComments, sanitizeComments, DRIVE_IMPORT_PREFIX, type TaskCommentAttachment } from "./checklist";
import { putObject, storageEnabled, S3_BUCKET, MAX_FILE_BYTES } from "./storage/s3";
import { safeKeyName } from "./storage/access";
import { driveDownload, driveThumbnail, driveVersionOf, type DriveFile } from "./google-drive";

/**
 * Artes do Drive → anexos da tarefa. No MinIO fica só a PRÉVIA leve (imagem
 * até 1600 px, capa do vídeo/PDF) — o original continua no Drive e "Baixar",
 * "Abrir" e tocar o vídeo buscam de lá (StorageObject.driveLinked; ver
 * lib/storage/drive-linked). A partir daí é tudo o mesmo caminho: carrossel,
 * link de aprovação, Antes/Agora. Sem limite de tamanho do original.
 *
 * Arquivo que já veio e mudou no Drive entra como NOVA VERSÃO ligada à cópia
 * anterior (rep) — o ajuste pedido nele fica feito e a linha do tempo registra.
 */

export type DriveImportState = "new" | "imported" | "changed";

/** Cópias já trazidas dos arquivos, por arquivo do Drive (a mais recente). */
export async function importedCopies(projectId: string, driveFileIds: string[]) {
  if (!driveFileIds.length) return new Map<string, { id: string; taskId: string; version: string | null }>();
  const rows = await prisma.storageObject.findMany({
    where:   { driveFileId: { in: driveFileIds }, projectTask: { projectId } },
    orderBy: { createdAt: "asc" },
    select:  { id: true, driveFileId: true, driveVersion: true, projectTaskId: true },
  });
  const out = new Map<string, { id: string; taskId: string; version: string | null }>();
  for (const r of rows) out.set(r.driveFileId!, { id: r.id, taskId: r.projectTaskId!, version: r.driveVersion });
  return out;
}

export function importState(f: DriveFile, copy: { version: string | null } | undefined): DriveImportState {
  if (!copy) return "new";
  return copy.version === driveVersionOf(f) ? "imported" : "changed";
}

const PREVIEW_PX = 1600;

/**
 * Prévia leve do arquivo: miniatura do próprio Drive em 1600 px (não baixa o
 * original). Imagem sem miniatura (recém-subida) → baixa e reduz aqui.
 */
async function previewOf(f: DriveFile): Promise<{ buf: Buffer; type: string } | null> {
  const t = await driveThumbnail(f, PREVIEW_PX).catch(() => null);
  if (t && t.buf.length > 0) return t;
  if (!/^image\/(png|jpe?g|webp|avif|gif)$/i.test(f.mimeType) || (f.size ?? 0) > MAX_FILE_BYTES) return null;
  try {
    const src = await driveDownload(f.id, MAX_FILE_BYTES);
    const sharp = (await import("sharp")).default;
    const out = await sharp(src, { limitInputPixels: 100_000_000 })
      .rotate()
      .resize({ width: PREVIEW_PX, height: PREVIEW_PX, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    return { buf: out, type: "image/webp" };
  } catch {
    return null;
  }
}

/**
 * Traz os arquivos pra tarefa. Pula o que já está igual; o que mudou entra
 * como versão nova da cópia anterior DESTA tarefa.
 */
export async function importDriveFiles(
  taskId: string,
  files: DriveFile[],
  author: { id?: string | null; name?: string | null },
  opts: { rep?: string } = {},
): Promise<{ imported: number; versions: number; skipped: number; errors: string[] }> {
  if (!storageEnabled()) throw new Error("Storage (MinIO) não configurado");
  const task = await prisma.projectTask.findUnique({
    where:  { id: taskId },
    select: { id: true, projectId: true, project: { select: { setor: { select: { companyId: true } } } } },
  });
  if (!task) throw new Error("Tarefa não encontrada");
  const agencyId = task.project.setor.companyId;
  // Sessão de usuário que já não existe (apagado, ambiente de teste) não pode
  // derrubar a cópia por causa da referência de quem subiu.
  const uploaderId = author.id && (await prisma.user.findUnique({ where: { id: author.id }, select: { id: true } })) ? author.id : null;

  const prev = await prisma.storageObject.findMany({
    where:   { projectTaskId: taskId, driveFileId: { in: files.map((f) => f.id) } },
    orderBy: { createdAt: "asc" },
    select:  { id: true, driveFileId: true, driveVersion: true, fileName: true },
  });
  const last = new Map(prev.map((p) => [p.driveFileId!, p]));

  const snaps: TaskCommentAttachment[] = [];
  const errors: string[] = [];
  let skipped = 0;
  for (const f of files) {
    const before = last.get(f.id);
    const version = driveVersionOf(f);
    // `opts.rep`: versão nova de um anexo escolhido (ex.: arte reprovada que
    // veio do computador) — vale pro 1º arquivo, mesmo já trazido antes.
    const repId = opts.rep && snaps.length === 0 && !errors.length ? opts.rep : before?.id;
    if (before && before.driveVersion === version && !(opts.rep && repId === opts.rep)) { skipped++; continue; }
    try {
      const key = `companies/${agencyId}/project-tasks/${taskId}/${randomUUID()}/${safeKeyName(f.name)}.previa`;
      const prev = await previewOf(f);
      if (prev) await putObject(key, prev.buf, prev.type);
      else if (/^image\//.test(f.mimeType)) throw new Error("não consegui gerar a prévia");
      const size = f.size ?? 0;
      const obj = await prisma.storageObject.create({
        data: {
          companyId: agencyId, bucket: S3_BUCKET, key, fileName: f.name, mimeType: f.mimeType || "application/octet-stream",
          size, status: "READY", projectTaskId: taskId, driveFileId: f.id, driveVersion: version, driveLinked: true,
          uploadedById: uploaderId,
        },
      });
      snaps.push({ id: obj.id, fileName: f.name, mimeType: obj.mimeType, size, ...(repId ? { rep: repId } : {}) });
    } catch (e) {
      errors.push(`${f.name}: ${(e as Error)?.message ?? e}`);
    }
  }

  if (snaps.length) {
    const fresh = await prisma.projectTask.findUnique({ where: { id: taskId }, select: { comments: true } });
    const versions = snaps.filter((s) => s.rep).length;
    const novos = snaps.length - versions;
    const partes = [
      novos ? `${novos} arquivo${novos > 1 ? "s" : ""}` : "",
      versions ? `${versions} versão${versions > 1 ? "ões" : ""} nova${versions > 1 ? "s" : ""}` : "",
    ].filter(Boolean).join(" + ");
    const next = [...readComments(fresh?.comments), {
      text: `${DRIVE_IMPORT_PREFIX} (${partes})`,
      at: new Date().toISOString(),
      ...(author.name ? { au: author.name } : {}),
      attachments: snaps,
    }];
    await prisma.projectTask.update({ where: { id: taskId }, data: { comments: sanitizeComments(next) ?? Prisma.DbNull } });

    // Versão nova de arte que voltou com ajuste: o ajuste fica feito (mesma
    // regra do "Subir nova versão").
    const reps = snaps.filter((s) => s.rep);
    const prevName = new Map(prev.map((p) => [p.id, p.fileName]));
    for (const c of readComments(fresh?.comments)) for (const att of c.attachments ?? []) if (!prevName.has(att.id)) prevName.set(att.id, att.fileName);
    if (reps.length) {
      await prisma.projectTaskAdjustment.updateMany({
        where: { taskId, fileId: { in: reps.map((a) => a.rep!) }, sentAt: { not: null }, doneAt: null },
        data:  { doneAt: new Date(), doneByName: author.name ?? "Equipe" },
      }).catch(() => {});
    }
    await prisma.projectTaskEvent.createMany({
      data: [
        ...(novos ? [{
          taskId, projectId: task.projectId, type: "DRIVE_IMPORT",
          toText: snaps.filter((s) => !s.rep).map((s) => s.fileName).join(", ").slice(0, 500),
          authorId: author.id ?? null, authorName: author.name ?? null,
        }] : []),
        ...reps.map((a) => ({
          taskId, projectId: task.projectId, type: "VERSION", fromText: prevName.get(a.rep!) ?? null, toText: a.fileName,
          authorId: author.id ?? null, authorName: author.name ?? null,
        })),
      ],
    }).catch(() => {});
  }
  return { imported: snaps.length - snaps.filter((s) => s.rep).length, versions: snaps.filter((s) => s.rep).length, skipped, errors };
}
