import { getObjectBuffer } from "./s3";
import { imageVariant, type ImageVariant } from "./thumb";
import { driveMedia } from "../google-drive";

/**
 * Arquivo "ligado ao Drive" (StorageObject.driveLinked): no MinIO fica só a
 * prévia leve (webp até 1600 px pra imagem; capa pro vídeo/PDF). Ver usa a
 * prévia; "Baixar", "Abrir" e tocar o vídeo buscam o ORIGINAL no Drive pela
 * conta do GoHub — o cliente não precisa de acesso ao Drive.
 */

export type DriveLinkedObj = { key: string; fileName: string; mimeType: string; driveFileId: string | null; driveLinked: boolean };

export const isDriveLinked = (o: { driveLinked?: boolean | null; driveFileId?: string | null }) => !!o.driveLinked && !!o.driveFileId;

function previewResponse(buf: Buffer, type = "image/webp"): Response {
  return new Response(new Uint8Array(buf), {
    headers: { "Content-Type": type, "Content-Length": String(buf.length), "Cache-Control": "private, max-age=604800, immutable" },
  });
}

/** Prévia guardada no MinIO (null se não tem). */
async function preview(o: DriveLinkedObj, v: ImageVariant | null): Promise<Response | null> {
  try {
    if (v === "thumb") {
      const t = await imageVariant({ key: o.key, mimeType: "image/webp" }, "thumb");
      if (t) return previewResponse(t);
    }
    const buf = await getObjectBuffer(o.key);
    return previewResponse(buf, buf[0] === 0xff ? "image/jpeg" : buf[0] === 0x89 ? "image/png" : "image/webp");
  } catch {
    return null;
  }
}

/**
 * Resposta pra um arquivo ligado ao Drive.
 *   variant (thumb/view) → prévia do MinIO
 *   sem variant          → original do Drive (repassa Range: o <video> avança)
 * Drive fora do ar / arquivo apagado lá → imagem cai na prévia; o resto 404.
 */
export async function driveLinkedResponse(
  req: Request,
  o: DriveLinkedObj,
  opts: { download: boolean; variant: ImageVariant | null },
): Promise<Response> {
  if (opts.variant && !opts.download) {
    const p = await preview(o, opts.variant);
    if (p) return p;
  }
  const res = await driveMedia(o.driveFileId!, req.headers.get("range")).catch(() => null);
  if (!res || (res.status !== 200 && res.status !== 206) || !res.body) {
    if (!opts.download && o.mimeType.startsWith("image/")) {
      const p = await preview(o, "view");
      if (p) return p;
    }
    return new Response("Arquivo não encontrado no Google Drive", { status: res?.status === 416 ? 416 : 404 });
  }
  const headers = new Headers({
    "Content-Type": o.mimeType || res.headers.get("content-type") || "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=300",
    "X-Content-Type-Options": "nosniff",
  });
  for (const h of ["content-length", "content-range"]) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  const ascii = o.fileName.replace(/[^\w.\- ]+/g, "_");
  headers.set(
    "Content-Disposition",
    `${opts.download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(o.fileName)}`,
  );
  return new Response(res.body, { status: res.status, headers });
}
