import type Anthropic from "@anthropic-ai/sdk";
import type { ToolDef } from "./types";
import { consultaTools } from "./consulta";
import { criarTools } from "./criar";
import { notasTools } from "./notas";
import { financeiroTools, cobrancasTools } from "./financeiro";
import { filaDoDia } from "./fila";
import { avisarNoWhatsapp } from "./avisos";
import { leadsTools, concluirTarefaLead } from "./leads";
import { gruposTools } from "./grupos";
import { conversasTools } from "./conversas";
import { projetosTools } from "./projetos";
import { emailsTools } from "./emails";
import { centralTools } from "./central";
import { clientesTools } from "./clientes";
import { siteTools } from "./site";
import { memoriaTools } from "./memoria";
import { sugestoesTools } from "./sugestoes";

export type { ToolDef, ToolContext, ToolResult, ToolChannel } from "./types";
export { buildFilaDoDia, formatFila, type FilaDoDia, type FilaItem } from "./fila";

/** Lista completa e ORDENADA (ordem estável = cache de prompt estável). */
export const ALL_TOOLS: ToolDef[] = [
  filaDoDia,
  ...consultaTools,
  ...gruposTools,
  ...conversasTools,
  ...projetosTools,
  ...emailsTools,
  ...centralTools,
  ...notasTools,
  ...criarTools,
  ...leadsTools,
  ...financeiroTools,
  // No fim de propósito: entrar no meio mudaria a ordem das anteriores.
  ...clientesTools,
  ...cobrancasTools,
  concluirTarefaLead,
  ...memoriaTools,
  ...sugestoesTools,
];

/** Só pelo MCP: no chat/WhatsApp a resposta já vai pro canal. */
// publicar_no_site: o HTML inteiro vem do Claude — no chat/WhatsApp não cabe.
export const MCP_ONLY_TOOLS: ToolDef[] = [avisarNoWhatsapp, ...siteTools];

const BY_NAME = new Map([...ALL_TOOLS, ...MCP_ONLY_TOOLS].map((t) => [t.name, t]));

export function getTool(name: string): ToolDef | undefined {
  return BY_NAME.get(name);
}

/** Definições no formato da API da Anthropic. */
export function anthropicToolDefs(): Anthropic.Tool[] {
  return ALL_TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
}

/** Definições no formato MCP (tools/list). */
export function mcpToolDefs() {
  return [...ALL_TOOLS, ...MCP_ONLY_TOOLS].map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }));
}
