import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  driveEnabled, driveServiceEmail, driveGet, parseDriveId, isFolder, listDriveFolder, findInListing, DriveError, type DriveFile,
} from "@/lib/google-drive";
import { groupPosts, matchPost, taskCode } from "@/lib/drive-match";
import { importedCopies, importState, importDriveFiles } from "@/lib/drive-files";
import { driveStep } from "./auth";

/**
 * Artes da etapa no Google Drive.
 *   GET  → pasta ligada + posts (arquivos agrupados) com a tarefa sugerida
 *   PUT  { folderUrl } → liga a pasta (null/"" desliga)
 *   POST { items: [{ taskId, fileIds }] } → traz os arquivos pras tarefas
 */

type Params = { params: Promise<{ id: string; stepId: string }> };

const fail = (e: unknown) =>
  e instanceof DriveError
    ? NextResponse.json({ error: e.message }, { status: e.status })
    : NextResponse.json({ error: (e as Error)?.message ?? "Falha ao falar com o Google Drive" }, { status: 502 });

async function stepTasks(stepId: string) {
  return prisma.projectTask.findMany({
    where:   { projectServiceId: stepId, ignoredAt: null },
    orderBy: [{ done: "asc" }, { dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
    select:  { id: true, title: true, done: true, status: true },
  });
}

export async function GET(req: NextRequest, { params }: Params) {
  const { id, stepId } = await params;
  const a = await driveStep(id, stepId);
  if ("error" in a) return a.error;
  const base = { enabled: driveEnabled(), serviceEmail: driveServiceEmail() };
  const tasks = (await stepTasks(stepId)).map((t) => ({ ...t, code: taskCode(t.id) }));
  if (!a.step.driveFolderId || !base.enabled) {
    return NextResponse.json({ ...base, folder: null, posts: [], tasks });
  }
  try {
    const listing = await listDriveFolder(a.step.driveFolderId, { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
    const posts = groupPosts(listing);
    const copies = await importedCopies(id, posts.flatMap((p) => p.files.map((f) => f.id)));
    const thumb = (fid: string) => `/api/projetos/${id}/servicos/${stepId}/drive/thumb?f=${encodeURIComponent(fid)}`;
    return NextResponse.json({
      ...base,
      folder: { id: a.step.driveFolderId, name: a.step.driveFolderName, url: `https://drive.google.com/drive/folders/${a.step.driveFolderId}` },
      tasks,
      posts: posts.map((p) => {
        // Já trazido pra uma tarefa: ela manda (não muda de tarefa sozinho).
        const fromCopy = p.files.map((f) => copies.get(f.id)?.taskId).find(Boolean);
        const match = fromCopy ? { taskId: fromCopy, by: "trazido" as const } : matchPost(p, tasks);
        return {
          key: p.key, name: p.name, folder: p.folder, match,
          files: p.files.map((f) => ({
            id: f.id, name: f.name, mimeType: f.mimeType, size: f.size, modifiedTime: f.modifiedTime,
            state: importState(f, copies.get(f.id)), thumb: f.thumbnailLink ? thumb(f.id) : null,
          })),
        };
      }),
    });
  } catch (e) {
    return NextResponse.json({
      ...base, tasks, posts: [],
      folder: { id: a.step.driveFolderId, name: a.step.driveFolderName, url: `https://drive.google.com/drive/folders/${a.step.driveFolderId}` },
      error: e instanceof DriveError ? e.message : "Falha ao ler a pasta no Google Drive",
    });
  }
}

export async function PUT(req: NextRequest, { params }: Params) {
  const { id, stepId } = await params;
  const a = await driveStep(id, stepId);
  if ("error" in a) return a.error;
  const body = await req.json().catch(() => ({}));
  const raw = typeof body?.folderUrl === "string" ? body.folderUrl.trim() : "";
  if (!raw) {
    await prisma.projectService.update({ where: { id: stepId }, data: { driveFolderId: null, driveFolderName: null } });
    return NextResponse.json({ ok: true, folder: null });
  }
  if (!driveEnabled()) return NextResponse.json({ error: "Google Drive não configurado no servidor." }, { status: 503 });
  const folderId = parseDriveId(raw);
  if (!folderId) return NextResponse.json({ error: "Não reconheci esse link. Abra a pasta no Drive e copie o endereço da barra do navegador." }, { status: 400 });
  try {
    const f = await driveGet(folderId);
    if (!isFolder(f)) return NextResponse.json({ error: "Esse link é de um arquivo. Cole o link da PASTA onde ficam as artes." }, { status: 400 });
    await prisma.projectService.update({ where: { id: stepId }, data: { driveFolderId: f.id, driveFolderName: f.name.slice(0, 200) } });
    return NextResponse.json({ ok: true, folder: { id: f.id, name: f.name } });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: NextRequest, { params }: Params) {
  const { id, stepId } = await params;
  const a = await driveStep(id, stepId);
  if ("error" in a) return a.error;
  if (!a.step.driveFolderId) return NextResponse.json({ error: "Ligue uma pasta do Drive nesta etapa primeiro." }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const raw: unknown[] = Array.isArray(body?.items) ? body.items : [];
  const items = raw
    .filter((x): x is { taskId: string; fileIds: unknown[] } =>
      !!x && typeof (x as { taskId?: unknown }).taskId === "string" && Array.isArray((x as { fileIds?: unknown }).fileIds))
    .map((x) => ({ taskId: x.taskId, fileIds: x.fileIds.map(String).slice(0, 30) }))
    .slice(0, 60);
  if (!items.length) return NextResponse.json({ error: "Escolha pelo menos um post e a tarefa dele." }, { status: 400 });

  // Só tarefas desta etapa, e só arquivos desta pasta.
  const allowed = new Set((await stepTasks(stepId)).map((t) => t.id));
  if (items.some((it) => !allowed.has(it.taskId))) return NextResponse.json({ error: "Tarefa fora desta etapa." }, { status: 400 });
  try {
    const listing = await listDriveFolder(a.step.driveFolderId, { fresh: true });
    const result = { imported: 0, versions: 0, skipped: 0, errors: [] as string[] };
    for (const it of items) {
      const files = it.fileIds.map((fid) => findInListing(listing, fid)).filter((f): f is DriveFile => !!f);
      if (!files.length) continue;
      const r = await importDriveFiles(it.taskId, files, a.user);
      result.imported += r.imported;
      result.versions += r.versions;
      result.skipped  += r.skipped;
      result.errors.push(...r.errors);
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return fail(e);
  }
}
