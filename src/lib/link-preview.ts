/**
 * link-preview.ts
 *
 * Preview de link (thumb + título) das mensagens do WhatsApp.
 *
 * Quem gera o preview é o WhatsApp de quem MANDOU: ele já vem pronto dentro de
 * `extendedTextMessage` (title, description, canonicalUrl e jpegThumbnail).
 * Até aqui a gente lia só o `.text` e jogava o resto fora — a miniatura ficava
 * enterrada no rawPayload. Este helper tira dali o que a UI precisa.
 *
 * Nada é buscado na internet: é só o que o WhatsApp já entregou. Por isso
 * funciona pra YouTube, Instagram e qualquer site, sem token e sem risco de
 * bloqueio.
 *
 * A miniatura vai pra uma COLUNA PRÓPRIA (Message.linkThumb), nunca pro JSON do
 * preview: a listagem de mensagens não pode trafegar blob (ver o aviso em
 * /api/whatsapp/messages). A UI sabe que existe thumb pelo `hasThumb` e busca a
 * imagem sob demanda em /api/whatsapp/messages/[id]/link-thumb.
 */

// jpegThumbnail de link costuma ter 2–30KB em base64. 200KB é teto generoso
// que ainda não reintroduz blob gigante no Postgres.
const MAX_THUMB_B64 = 200_000;
const MAX_TITLE = 300;
const MAX_DESC = 600;

export interface LinkPreviewMeta {
  url: string;
  title: string | null;
  description: string | null;
  host: string | null;
  hasThumb: boolean;
}

/** Buffer serializado em JSON ({type:"Buffer",data:[...]}) ou string → base64. */
export function coerceBase64(v: any): string | null {
  if (!v) return null;
  if (typeof v === "string") return v;
  if (typeof v === "object" && Array.isArray(v.data)) {
    try { return Buffer.from(v.data).toString("base64"); } catch { return null; }
  }
  return null;
}

function clean(v: any, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max) + "…" : t;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Lê o preview de dentro da mensagem crua da Evolution (`data.message`).
 * Devolve `{ preview: null, thumb: null }` quando não há nada que valha um card
 * — link sem título e sem miniatura já fica clicável pelo texto, um card vazio
 * só ocuparia espaço.
 */
export function extractLinkPreview(
  message: any,
): { preview: LinkPreviewMeta | null; thumb: string | null } {
  const ext = message?.extendedTextMessage;
  if (!ext) return { preview: null, thumb: null };

  const rawUrl = clean(ext.canonicalUrl, 2000) ?? clean(ext.matchedText, 2000);
  if (!rawUrl) return { preview: null, thumb: null };

  const title = clean(ext.title, MAX_TITLE);
  const description = clean(ext.description, MAX_DESC);

  let thumb = coerceBase64(ext.jpegThumbnail);
  if (thumb && thumb.length > MAX_THUMB_B64) thumb = null;

  // Sem título e sem imagem não há card: o link já está clicável no texto.
  if (!title && !thumb) return { preview: null, thumb: null };

  return {
    preview: {
      url: rawUrl,
      title,
      description,
      host: hostOf(rawUrl),
      hasThumb: !!thumb,
    },
    thumb,
  };
}
