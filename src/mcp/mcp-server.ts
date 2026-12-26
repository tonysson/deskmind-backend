import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import type { ToolContext } from "../agent/tools/tool.js";
import type { ToolRegistry } from "../agent/tools/tool-registry.js";

// 6.1a : le PONT entre nos outils et le protocole MCP. Il ne contient aucun outil : il publie ceux du registre.
// `ctx` (tenant, rôle) est fixé ici, par le serveur. Il n'apparaît pas dans le schéma, donc aucun client ne peut le choisir.
export function createMcpServer(tools: ToolRegistry, ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "deskmind", version: "1.0.0" });

  for (const { name, description, inputSchema } of tools.definitions()) {
    server.registerTool(name, { description, inputSchema: fromJsonSchema(inputSchema) }, async (input) => {
      // Le même chemin que notre agent : validation zod, délai maximum, journal, erreurs sans détail interne.
      const outcome = await tools.run({ id: "mcp", name, input }, ctx);
      return { content: [{ type: "text", text: outcome.content }], isError: outcome.isError };
    });
  }
  return server;
}