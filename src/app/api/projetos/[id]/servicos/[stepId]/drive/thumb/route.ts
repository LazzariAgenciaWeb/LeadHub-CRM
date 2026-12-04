import { NextRequest, NextResponse } from "next/server";
import { listDriveFolder, findInListing, driveThumbnail } from "@/lib/google-drive";
import { driveStep } from "../auth";

// GET /api/projetos/[id]/servicos/[stepId]/drive/thumb?f=<arquivo do Drive>
// Miniatura de uma arte da pasta ligada à etapa. Só arquivo DESSA pasta — a
// conta do GoHub enxerga pastas de várias agências, então o id sozinho não basta.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; stepId: string }> }) {
  const { id, stepId } = await params;
  const a = await driveStep(id, stepId);
  if ("error" in a) return a.error;
  const fileId = req.nextUrl.searchParams.get("f") ?? "";
  if (!a.step.driveFolderId || !fileId) return new NextResponse(null, { status: 404 });
  try {
    const file = findInListing(await listDriveFolder(a.step.driveFolderId), fileId);
    if (!file) return new NextResponse(null, { status: 404 });
    const t = await driveThumbnail(file, 400);
    if (!t) return new NextResponse(null, { status: 404 });
    return new NextResponse(new Uint8Array(t.buf), {
      headers: { "Content-Type": t.type, "Cache-Control": "private, max-age=3600" },
    });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
