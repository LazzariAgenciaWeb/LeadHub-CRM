import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { pieceLinks } from "@/lib/approval";
import { driveEnabled, driveGet, driveMedia, parseDriveId } from "@/lib/google-drive";

// GET /api/aprovar/[token]/drive/[driveId]
//
// Vídeo/imagem do Google Drive servido pela conta do GoHub — o cliente assiste sem
// precisar de acesso ao arquivo no Drive. O token só abre vídeos que estão
// NA PEÇA desta tarefa (link colado pela equipe), nada mais do Drive.
// ?download=1 → baixa o arquivo original com o nome do Drive.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string; driveId: string }> },
) {
  const { token, driveId } = await params;
  if (!driveEnabled()) return new NextResponse("Não encontrado", { status: 404 });

  const task = await prisma.projectTask.findUnique({
    where:  { approvalToken: token },
    select: { id: true, comments: true, approvalRound: true, approvalLinks: true },
  });
  if (!task) return new NextResponse("Não encontrado", { status: 404 });
  const links = await pieceLinks(task);
  if (!links.some((l) => parseDriveId(l.url) === driveId)) return new NextResponse("Não encontrado", { status: 404 });

  const res = await driveMedia(driveId, req.headers.get("range")).catch(() => null);
  if (!res || (res.status !== 200 && res.status !== 206) || !res.body) {
    return new NextResponse("Não encontrado", { status: res?.status === 416 ? 416 : 404 });
  }
  const headers = new Headers({
    "Content-Type": res.headers.get("content-type") ?? "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=300",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.nextUrl.searchParams.get("download") === "1") {
    const name = (await driveGet(driveId).catch(() => null))?.name || "video.mp4";
    headers.set("Content-Disposition", `attachment; filename="${name.replace(/[^\w.\- ]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  }
  for (const h of ["content-length", "content-range"]) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new NextResponse(res.body, { status: res.status, headers });
}
