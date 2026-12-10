import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { assertModule } from "@/lib/billing";
import { getEffectiveSession } from "@/lib/effective-session";
import { getViewer, canSeeProject } from "@/lib/visibility";
import { isClientPortalUser } from "@/lib/client-portal";
import {
  driveEnabled, driveServiceEmail, driveGet, driveFileMeta, driveSearchByName, driveVersionOf, parseDriveId, isFolder, isMedia,
  listDriveFolder, DriveError, type DriveFile,
} from "@/lib/google-drive";
import { importDriveFiles } from "@/lib/drive-files";
import { taskCode, foldName } from "@/lib/drive-match";
import { readComments } from "@/lib/checklist";

/**
 * Google Drive direto na tarefa (sem ligar pasta na etapa).
 *   GET  → Drive ligado? quantos vieram de lá + arquivos no Drive com o ID
 *          da tarefa no nome que ainda não vieram (ou mudaram)
 *   POST { url } → traz o arquivo (ou as artes da pasta) do link
 *   POST { ids } → traz esses arquivos (achados pelo ID)
 *   + { rep } → o (1º) arquivo entra como VERSÃO NOVA desse anexo (reprovado)
 *   POST {}      → confere os arquivos que já vieram e traz o que mudou como versão nova
 */

type Params = { params: Promise<{ id: string; taskId: string }> };

async function authorize(projectId: string, taskId: string) {
  const session = await getEffectiveSession();
  if (!session) return { error: NextResponse.json({ error: "Não autorizado" }, { status: 401 }) };
  const gate = await assertModule(session, "projetos");
  if (!gate.ok) return { error: gate.response };
  const user = session.user as { id?: string; name?: string | null; role?: string; companyId?: string };
  const task = await prisma.projectTask.findUnique({
    where:  { id: taskId },
    select: {
      id: true, projectId: true,
      project: {
        select: {
          visibility: true, setorId: true, setor: { select: { companyId: true } },
          members: { select: { userId: true } }, accessUsers: { select: { userId: true } },
        },
      },
    },
  });
  if (!task || task.projectId !== projectId) return { error: NextResponse.json({ error: "Tarefa não encontrada" }, { status: 404 }) };
  if (user.role !== "SUPER_ADMIN" && task.project.setor.companyId !== user.companyId) {
    return { error: NextResponse.json({ error: "Sem permissão" }, { status: 403 }) };
  }
  if (await isClientPortalUser(session)) return { error: NextResponse.json({ error: "Sem permissão" }, { status: 403 }) };
  const viewer = await getViewer(session);
  if (!canSeeProject(viewer, {
    visibility: task.project.visibility, setorId: task.project.setorId,
    memberIds: task.project.members.map((m) => m.userId), accessUserIds: task.project.accessUsers.map((a) => a.userId),
  })) return { error: NextResponse.json({ error: "Sem permissão" }, { status: 403 }) };
  return { task, user: { id: user.id ?? null, name: user.name ?? null } };
}

const fail = (e: unknown) =>
  e instanceof DriveError
    ? NextResponse.json({ error: e.message }, { status: e.status })
    : NextResponse.json({ error: (e as Error)?.message ?? "Falha ao falar com o Google Drive" }, { status: 502 });

/** Arquivos do Drive que já vieram pra esta tarefa (um por arquivo do Drive). */
async function linkedDriveIds(taskId: string): Promise<string[]> {
  const rows = await prisma.storageObject.findMany({
    where:  { projectTaskId: taskId, driveFileId: { not: null } },
    select: { driveFileId: true },
  });
  return [...new Set(rows.map((r) => r.driveFileId!))];
}

/** Arquivos do Drive com o ID da tarefa como palavra no nome ("K7Q2X - …", "…_K7Q2X_1"). */
async function filesWithCode(taskId: string): Promise<DriveFile[]> {
  const code = taskCode(taskId);
  const found = await driveSearchByName(code);
  const low = code.toLowerCase();
  return found.filter((f) => foldName(f.name.replace(/\.[a-z0-9]{2,5}$/i, "")).split(" ").includes(low));
}

export async function GET(_req: NextRequest, { params }: Params) {
  const { id, taskId } = await params;
  const a = await authorize(id, taskId);
  if ("error" in a) return a.error;
  const base = { enabled: driveEnabled(), serviceEmail: driveServiceEmail(), code: taskCode(taskId), linked: (await linkedDriveIds(taskId)).length };
  if (!base.enabled) return NextResponse.json({ ...base, found: [] });
  // Achados pelo ID: só os que ainda não vieram, ou que mudaram no Drive.
  type Found = { id: string; name: string; mimeType: string; state: "new" | "changed" };
  let found: Found[] = [];
  let searchError: string | null = null;
  try {
    const files = await filesWithCode(taskId);
    const copies = await prisma.storageObject.findMany({
      where:   { projectTaskId: taskId, driveFileId: { in: files.map((f) => f.id) } },
      orderBy: { createdAt: "asc" },
      select:  { driveFileId: true, driveVersion: true },
    });
    const last = new Map(copies.map((c) => [c.driveFileId!, c.driveVersion]));
    found = files.flatMap((f): Found[] => {
      const v = last.get(f.id);
      if (v === undefined) return [{ id: f.id, name: f.name, mimeType: f.mimeType, state: "new" }];
      return v === driveVersionOf(f) ? [] : [{ id: f.id, name: f.name, mimeType: f.mimeType, state: "changed" }];
    });
  } catch (e) {
    searchError = (e as Error)?.message ?? "Falha ao procurar no Drive";
  }
  return NextResponse.json({ ...base, found, searchError });
}

export async function POST(req: NextRequest, { params }: Params) {
  const { id, taskId } = await params;
  const a = await authorize(id, taskId);
  if ("error" in a) return a.error;
  if (!driveEnabled()) return NextResponse.json({ error: "Google Drive não configurado no servidor." }, { status: 503 });
  const body = await req.json().catch(() => ({}));
  const url = typeof body?.url === "string" ? body.url.trim() : "";
  let rep: string | undefined;
  if (typeof body?.rep === "string" && body.rep) {
    const t = await prisma.projectTask.findUnique({ where: { id: taskId }, select: { comments: true } });
    const ok = readComments(t?.comments).some((c) => (c.attachments ?? []).some((x) => x.id === body.rep));
    if (!ok) return NextResponse.json({ error: "Anexo a substituir não encontrado." }, { status: 404 });
    rep = body.rep;
  }

  try {
    let files: DriveFile[] = [];
    const ids = Array.isArray(body?.ids) ? body.ids.map(String).filter((x: string) => /^[\w-]{10,}$/.test(x)).slice(0, 50) : [];
    if (ids.length) {
      files = (await Promise.all(ids.map((d: string) => driveFileMeta(d).catch(() => null))))
        .filter((f): f is DriveFile => !!f && isMedia(f));
      if (!files.length) return NextResponse.json({ error: "A conta do GoHub não enxerga esses arquivos." }, { status: 404 });
    } else if (url) {
      const driveId = parseDriveId(url);
      if (!driveId) return NextResponse.json({ error: "Isso não parece um link do Google Drive." }, { status: 400 });
      const head = await driveGet(driveId);
      if (isFolder(head)) {
        const l = await listDriveFolder(head.id, { fresh: true });
        files = [...l.files, ...l.subfolders.flatMap((s) => s.files)];
        if (!files.length) return NextResponse.json({ error: "A pasta não tem imagem, vídeo nem PDF." }, { status: 400 });
      } else {
        const meta = await driveFileMeta(head.id);
        if (!meta) throw new DriveError(`A conta do GoHub não enxerga esse arquivo. Compartilhe com ${driveServiceEmail() ?? "a conta do GoHub"}.`, 404);
        if (!isMedia(meta)) return NextResponse.json({ error: "Só dá pra trazer imagem, vídeo ou PDF (Docs/Planilhas ficam como link)." }, { status: 400 });
        files = [meta];
      }
    } else {
      // Atualizar: confere cada arquivo que já veio; o que mudou entra como versão nova.
      const ids = await linkedDriveIds(taskId);
      if (!ids.length) return NextResponse.json({ error: "Nenhum arquivo desta tarefa veio do Drive ainda." }, { status: 400 });
      files = (await Promise.all(ids.map((d) => driveFileMeta(d).catch(() => null)))).filter((f): f is DriveFile => !!f);
    }
    if (rep) files = files.slice(0, 1);
    const r = await importDriveFiles(taskId, files, a.user, { rep });
    // Andamentos atualizados: a tela troca a arte reprovada pela versão nova na hora.
    const t = await prisma.projectTask.findUnique({ where: { id: taskId }, select: { comments: true } });
    return NextResponse.json({ ...r, comments: readComments(t?.comments) });
  } catch (e) {
    return fail(e);
  }
}
