/**
 * Artes da pasta do Drive → posts → tarefas. Parte "pura" (sem banco nem
 * rede), usada no servidor e na tela.
 *
 * Post = subpasta inteira, OU arquivos soltos com o mesmo nome e número no fim
 * ("Reforma - 1.png", "Reforma - 2.png" = carrossel "Reforma").
 *
 * Ligação com a tarefa, nessa ordem:
 *   1. ID da tarefa no nome do arquivo ("K7Q2X - Reforma - 1.png");
 *   2. nome da tarefa igual ao do post (sem ligar pra acento/maiúscula);
 *   3. um contém o outro, quando só uma tarefa encaixa;
 *   senão fica pra equipe escolher.
 */

/** ID curto da tarefa (5 letras/números), pra pôr no nome do arquivo. */
export function taskCode(taskId: string): string {
  return taskId.slice(-5).toUpperCase();
}

export function foldName(s: string): string {
  return s
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const stripExt = (n: string) => n.replace(/\.[a-z0-9]{2,5}$/i, "");

/** Nome do post sem o número do slide: "Reforma - 1_" → "Reforma"; "P01_Rosa_v2_03" → "P01_Rosa_v2". */
export function postBaseName(fileName: string): string {
  const n = stripExt(fileName).replace(/[\s_\-–.]+$/, "");
  // Só 1–2 dígitos soltos no fim ("2026" em "Black Friday 2026" fica).
  const base = n.replace(/[\s_\-–]*\(?(?<!\d)\d{1,2}\)?$/, "").replace(/[\s_\-–.]+$/, "");
  return base || n;
}

export type PostFile = { id: string; name: string; mimeType: string; modifiedTime: string; size: number | null };
export type DrivePost<F extends PostFile = PostFile> = { key: string; name: string; files: F[]; folder: boolean };

const collator = new Intl.Collator("pt-BR", { numeric: true, sensitivity: "base" });

export function groupPosts<F extends PostFile>(listing: { files: F[]; subfolders: { id: string; name: string; files: F[] }[] }): DrivePost<F>[] {
  const posts: DrivePost<F>[] = [];
  const byBase = new Map<string, DrivePost<F>>();
  for (const f of listing.files) {
    const base = postBaseName(f.name);
    const k = foldName(base) || f.id;
    let p = byBase.get(k);
    if (!p) { p = { key: `g:${k}`, name: base, files: [], folder: false }; byBase.set(k, p); posts.push(p); }
    p.files.push(f);
  }
  for (const s of listing.subfolders) posts.push({ key: `d:${s.id}`, name: s.name, files: [...s.files], folder: true });
  for (const p of posts) p.files.sort((a, b) => collator.compare(a.name, b.name));
  return posts.sort((a, b) => collator.compare(a.name, b.name));
}

export type MatchBy = "id" | "nome" | "parecido";

export function matchPost(
  post: { name: string; files: { name: string }[] },
  tasks: { id: string; title: string }[],
): { taskId: string; by: MatchBy } | null {
  // 1. ID no nome do post ou de qualquer arquivo dele.
  const tokens = new Set(
    [post.name, ...post.files.map((f) => f.name)].flatMap((n) => foldName(stripExt(n)).split(" ")),
  );
  const byCode = tasks.filter((t) => tokens.has(taskCode(t.id).toLowerCase()));
  if (byCode.length === 1) return { taskId: byCode[0].id, by: "id" };

  // 2. Nome igual (tirando o ID, se veio junto de outro).
  const codes = new Set(tasks.map((t) => taskCode(t.id).toLowerCase()));
  const clean = (s: string) => foldName(s).split(" ").filter((w) => !codes.has(w)).join(" ");
  const nomes = [clean(post.name), ...post.files.slice(0, 1).map((f) => clean(stripExt(f.name)))].filter(Boolean);
  const exact = tasks.filter((t) => nomes.includes(clean(t.title)));
  if (exact.length === 1) return { taskId: exact[0].id, by: "nome" };

  // 3. Um contém o outro ("05/12 Black Friday" ↔ "Black Friday"; "P01_OutubroRosa"
  //    ↔ "Outubro Rosa", por isso sem espaços) — só se for uma tarefa só.
  const n = (nomes[0] ?? "").replace(/ /g, "");
  if (n.length >= 6) {
    const near = tasks.filter((t) => {
      const ft = clean(t.title).replace(/ /g, "");
      return ft.length >= 6 && (n.includes(ft) || ft.includes(n));
    });
    if (near.length === 1) return { taskId: near[0].id, by: "parecido" };
  }
  return null;
}
