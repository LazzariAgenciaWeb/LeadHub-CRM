import { type ToolDef, ok, fail } from "./types";
import { approveSuggestion, dismissSuggestion, listPendingSuggestions } from "@/lib/personal-assistant/suggestions";

/**
 * Sugestões do assistente esperando aprovação (proativo). As pendentes já vão
 * no prompt; estas ferramentas resolvem "aprovar 1" / "dispensar 2" no chat e
 * no WhatsApp. A ação em si roda dentro de approveSuggestion.
 */

export const listarSugestoes: ToolDef<Record<string, never>> = {
  name: "listar_sugestoes",
  description: "Lista as sugestões que o assistente fez e estão esperando o usuário aprovar ou dispensar. Use quando ele perguntar 'quais sugestões?', 'o que você sugeriu?'.",
  input_schema: { type: "object", properties: {} },
  run: async (_i, ctx) => {
    const rows = await listPendingSuggestions(ctx.userId);
    if (!rows.length) return ok("Nenhuma sugestão esperando aprovação.");
    return ok(rows.map((r, i) => `${i + 1}. ${r.title} (id=${r.id})`).join("\n"), { data: rows });
  },
};

export const aprovarSugestao: ToolDef<{ id: string }> = {
  name: "aprovar_sugestao",
  description: "Aprova uma sugestão pendente pelo id: executa a ação que o assistente tinha proposto. Só chame quando o usuário aprovar explicitamente ('aprovar 1', 'pode', 'sim').",
  input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  mutating: true,
  run: async ({ id }, ctx) => {
    const r = await approveSuggestion(ctx.userId, String(id ?? ""), ctx.channel);
    return r.ok ? ok(r.message, { link: r.link }) : fail(r.error);
  },
};

export const dispensarSugestao: ToolDef<{ id: string }> = {
  name: "dispensar_sugestao",
  description: "Dispensa uma sugestão pendente pelo id: nada é feito e ela não volta a ser sugerida. Use quando o usuário recusar ('dispensar 2', 'não precisa', 'deixa').",
  input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  mutating: true,
  run: async ({ id }, ctx) => {
    const r = await dismissSuggestion(ctx.userId, String(id ?? ""));
    return r.ok ? ok(r.message) : fail(r.error);
  },
};

export const sugestoesTools = [listarSugestoes, aprovarSugestao, dispensarSugestao];
