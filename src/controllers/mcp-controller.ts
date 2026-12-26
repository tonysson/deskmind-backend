import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Request, Response } from "express";
import type { ToolRegistry } from "../agent/tools/tool-registry.js";
import { createMcpServer } from "../mcp/mcp-server.js";
import { authOf } from "../middlewares/authenticate.js";

// 6.1b : MCP en HTTP. Un serveur NEUF par requête, créé avec l'identité du jeton de CETTE requête :
// rien n'est gardé en mémoire entre deux appels, donc aucun mélange possible entre deux utilisateurs,
// et n'importe quelle instance de l'API peut répondre.
export function createMcpController({ mcpTools }: { mcpTools: ToolRegistry }) {
  return {
    handle: async (req: Request, res: Response) => {
      const auth = authOf(res);
      const handler = createMcpHandler(() => createMcpServer(mcpTools, auth));
      await toNodeHandler(handler)(req, res, req.body); // req.body : déjà lu par express.json()
    },
  };
}