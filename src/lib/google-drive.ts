import { createSign } from "crypto";

/**
 * Google Drive pela conta de serviço do GoHub (GOOGLE_DRIVE_SA_JSON = JSON da
 * chave, em base64 ou cru). A agência compartilha a pasta das artes com o
 * e-mail da conta e o GoHub lê dali — sem login do Google de ninguém.
 *
 * Só LEITURA (escopo drive.readonly), mesmo que a pasta esteja compartilhada
 * como Colaborador: nada aqui grava no Drive.
 */

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

let saCache: ServiceAccount | null | undefined;

function serviceAccount(): ServiceAccount | null {
  if (saCache !== undefined) return saCache;
  const raw = (process.env.GOOGLE_DRIVE_SA_JSON ?? "").trim();
  let sa: ServiceAccount | null = null;
  if (raw) {
    try {
      const json = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
      const o = JSON.parse(json);
      if (o?.client_email && o?.private_key) sa = { client_email: o.client_email, private_key: o.private_key, token_uri: o.token_uri };
    } catch { /* chave inválida → Drive desligado */ }
  }
  saCache = sa;
  return sa;
}

export function driveEnabled(): boolean {
  return !!serviceAccount();
}

/** E-mail com que a pasta precisa ser compartilhada. */
export function driveServiceEmail(): string | null {
  return serviceAccount()?.client_email ?? null;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

let tokenCache: { token: string; exp: number } | null = null;

async function accessToken(): Promise<string> {
  const sa = serviceAccount();
  if (!sa) throw new DriveError("Google Drive não configurado no servidor (GOOGLE_DRIVE_SA_JSON).", 503);
  if (tokenCache && tokenCache.exp - 60_000 > Date.now()) return tokenCache.token;
  const aud = sa.token_uri || "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/drive.readonly", aud, iat: now, exp: now + 3600,
  }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${claims}`);
  const jwt = `${head}.${claims}.${b64url(signer.sign(sa.private_key))}`;
  const res = await fetch(aud, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    cache: "no-store",
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.access_token) throw new DriveError("Não consegui entrar no Google Drive com a conta do GoHub.", 502);
  tokenCache = { token: data.access_token, exp: Date.now() + Number(data.expires_in ?? 3600) * 1000 };
  return tokenCache.token;
}

export class DriveError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const API = "https://www.googleapis.com/drive/v3";

async function driveFetch(path: string, params: Record<string, string> = {}): Promise<Response> {
  const token = await accessToken();
  const qs = new URLSearchParams({ supportsAllDrives: "true", ...params });
  return fetch(`${API}${path}?${qs}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
}

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  size: number | null;
  md5: string | null;
  thumbnailLink: string | null;
  parentId: string | null;
};

const FOLDER = "application/vnd.google-apps.folder";
const SHORTCUT = "application/vnd.google-apps.shortcut";
export const isFolder = (f: { mimeType: string }) => f.mimeType === FOLDER;

/** Arquivo que vira arte (imagem, vídeo, PDF). Docs/planilhas do Google ficam de fora. */
export const isMedia = (f: { mimeType: string }) => /^(image|video)\//.test(f.mimeType) || f.mimeType === "application/pdf";

/** Versão do arquivo: o conteúdo (md5) quando o Drive dá; senão a data da última alteração. */
export const driveVersionOf = (f: DriveFile) => f.md5 ?? f.modifiedTime;

/** Id da pasta/arquivo num link do Drive ("…/folders/<id>", "…/file/d/<id>", "?id=<id>") ou o id cru. */
export function parseDriveId(input: string): string | null {
  const s = input.trim();
  if (/^[\w-]{20,}$/.test(s)) return s;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (!/(^|\.)google\.com$/.test(u.hostname)) return null;
  const m = /\/(?:folders|file\/d|d)\/([\w-]{20,})/.exec(u.pathname);
  const id = m?.[1] ?? u.searchParams.get("id");
  return id && /^[\w-]{20,}$/.test(id) ? id : null;
}

/** Nome e tipo de uma pasta/arquivo — confirma que a conta do GoHub enxerga. */
export async function driveGet(id: string): Promise<{ id: string; name: string; mimeType: string }> {
  const res = await driveFetch(`/files/${encodeURIComponent(id)}`, { fields: "id,name,mimeType,shortcutDetails" });
  if (res.status === 404 || res.status === 403) {
    throw new DriveError(`A conta do GoHub não enxerga essa pasta. Compartilhe ela no Drive com ${driveServiceEmail() ?? "a conta do GoHub"}.`, 404);
  }
  if (!res.ok) throw new DriveError(`Google Drive respondeu ${res.status}.`, 502);
  const f = await res.json();
  if (f.mimeType === SHORTCUT && f.shortcutDetails?.targetId) return driveGet(f.shortcutDetails.targetId);
  return { id: f.id, name: f.name, mimeType: f.mimeType };
}

const LIST_FIELDS = "nextPageToken,files(id,name,mimeType,modifiedTime,size,md5Checksum,thumbnailLink,parents,shortcutDetails)";

async function listChildren(folderId: string): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let pageToken = "";
  for (let page = 0; page < 10; page++) {
    const res = await driveFetch("/files", {
      q: `'${folderId}' in parents and trashed = false`,
      fields: LIST_FIELDS,
      pageSize: "1000",
      includeItemsFromAllDrives: "true",
      orderBy: "name",
      ...(pageToken ? { pageToken } : {}),
    });
    if (res.status === 404 || res.status === 403) {
      throw new DriveError(`A conta do GoHub não enxerga essa pasta. Compartilhe ela no Drive com ${driveServiceEmail() ?? "a conta do GoHub"}.`, 404);
    }
    if (!res.ok) throw new DriveError(`Google Drive respondeu ${res.status}.`, 502);
    const data = await res.json();
    for (const f of data.files ?? []) {
      // Atalho pra pasta conta como pasta; atalho pra arquivo é ignorado (sem md5/miniatura).
      const isShortcutFolder = f.mimeType === SHORTCUT && f.shortcutDetails?.targetMimeType === FOLDER;
      out.push({
        id:            isShortcutFolder ? f.shortcutDetails.targetId : f.id,
        name:          String(f.name ?? ""),
        mimeType:      isShortcutFolder ? FOLDER : String(f.mimeType ?? ""),
        modifiedTime:  String(f.modifiedTime ?? ""),
        size:          f.size != null ? Number(f.size) : null,
        md5:           f.md5Checksum ?? null,
        thumbnailLink: f.thumbnailLink ?? null,
        parentId:      folderId,
      });
    }
    pageToken = data.nextPageToken ?? "";
    if (!pageToken) break;
  }
  return out;
}

export type DriveFolderListing = {
  files: DriveFile[]; // artes soltas na pasta
  subfolders: { id: string; name: string; files: DriveFile[] }[]; // 1 nível: cada subpasta = um post
};

// Cache curto: abrir a lista e carregar 30 miniaturas não pode virar 30 listagens.
const listCache = new Map<string, { at: number; data: DriveFolderListing }>();
const LIST_TTL = 2 * 60_000;
const MAX_SUBFOLDERS = 40;

/** Artes da pasta + das subpastas (um nível). `fresh` ignora o cache. */
export async function listDriveFolder(folderId: string, opts: { fresh?: boolean } = {}): Promise<DriveFolderListing> {
  const hit = listCache.get(folderId);
  if (!opts.fresh && hit && Date.now() - hit.at < LIST_TTL) return hit.data;
  const top = await listChildren(folderId);
  const subs = top.filter(isFolder).slice(0, MAX_SUBFOLDERS);
  const subfolders = await Promise.all(subs.map(async (s) => ({
    id: s.id, name: s.name, files: (await listChildren(s.id).catch(() => [])).filter(isMedia),
  })));
  const data = { files: top.filter(isMedia), subfolders: subfolders.filter((s) => s.files.length > 0) };
  listCache.set(folderId, { at: Date.now(), data });
  return data;
}

/** Arquivo da listagem (artes soltas ou de subpasta) — null se não é dessa pasta. */
export function findInListing(l: DriveFolderListing, fileId: string): DriveFile | null {
  return l.files.find((f) => f.id === fileId) ?? l.subfolders.flatMap((s) => s.files).find((f) => f.id === fileId) ?? null;
}

/** Baixa o arquivo (conteúdo original). */
export async function driveDownload(fileId: string, maxBytes: number): Promise<Buffer> {
  const res = await driveFetch(`/files/${encodeURIComponent(fileId)}`, { alt: "media" });
  if (!res.ok) throw new DriveError(`download ${res.status}`, 502);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new DriveError("acima do limite de tamanho", 413);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new DriveError("acima do limite de tamanho", 413);
  return buf;
}

/**
 * Miniatura do arquivo (bytes + tipo). O link de miniatura do Drive é privado
 * e expira; o GoHub busca com a própria credencial e repassa.
 */
export async function driveThumbnail(f: DriveFile, px = 400): Promise<{ buf: Buffer; type: string } | null> {
  if (!f.thumbnailLink) return null;
  const token = await accessToken();
  const url = f.thumbnailLink.replace(/=s\d+(-[a-z0-9-]+)?$/i, `=s${px}`);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }).catch(() => null);
  if (!res?.ok) return null;
  return { buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") ?? "image/jpeg" };
}

/**
 * Conteúdo do arquivo em streaming, repassando o pedaço pedido (`Range`) —
 * é o que o <video> do navegador usa pra tocar e avançar sem baixar tudo.
 * Devolve a resposta crua do Drive (200 ou 206).
 */
export async function driveMedia(fileId: string, range: string | null): Promise<Response> {
  const token = await accessToken();
  const qs = new URLSearchParams({ supportsAllDrives: "true", alt: "media" });
  return fetch(`${API}/files/${encodeURIComponent(fileId)}?${qs}`, {
    headers: { Authorization: `Bearer ${token}`, ...(range ? { Range: range } : {}) },
    cache: "no-store",
  });
}

/** Dados completos de UM arquivo (pra trazer pra tarefa). null se a conta não enxerga. */
export async function driveFileMeta(id: string): Promise<DriveFile | null> {
  const res = await driveFetch(`/files/${encodeURIComponent(id)}`, {
    fields: "id,name,mimeType,modifiedTime,size,md5Checksum,thumbnailLink,parents,trashed",
  });
  if (!res.ok) return null;
  const f = await res.json();
  if (f.trashed) return null;
  return {
    id: f.id, name: String(f.name ?? ""), mimeType: String(f.mimeType ?? ""), modifiedTime: String(f.modifiedTime ?? ""),
    size: f.size != null ? Number(f.size) : null, md5: f.md5Checksum ?? null, thumbnailLink: f.thumbnailLink ?? null,
    parentId: f.parents?.[0] ?? null,
  };
}

/**
 * Arquivos (imagem/vídeo/PDF) cujo nome contém `text`, em tudo que a conta do
 * GoHub enxerga (pastas e drives compartilhados). Usado pra achar as artes de
 * uma tarefa pelo ID curto no nome ("K7Q2X - Reforma - 1.png").
 */
export async function driveSearchByName(text: string, max = 50): Promise<DriveFile[]> {
  const safe = text.replace(/['\\]/g, "");
  if (safe.length < 4) return [];
  const res = await driveFetch("/files", {
    q: `name contains '${safe}' and trashed = false`,
    fields: "files(id,name,mimeType,modifiedTime,size,md5Checksum,thumbnailLink,parents)",
    pageSize: String(Math.min(max, 100)),
    includeItemsFromAllDrives: "true",
    corpora: "allDrives",
  });
  if (!res.ok) throw new DriveError(`Google Drive respondeu ${res.status}.`, 502);
  const data = await res.json();
  return (data.files ?? [])
    .map((f: Record<string, unknown> & { parents?: string[] }) => ({
      id: String(f.id), name: String(f.name ?? ""), mimeType: String(f.mimeType ?? ""), modifiedTime: String(f.modifiedTime ?? ""),
      size: f.size != null ? Number(f.size) : null, md5: (f.md5Checksum as string) ?? null,
      thumbnailLink: (f.thumbnailLink as string) ?? null, parentId: f.parents?.[0] ?? null,
    }))
    .filter(isMedia);
}
