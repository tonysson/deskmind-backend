import { serveStdio } from "@modelcontextprotocol/server/stdio";
import OpenAI from "openai";
import { pino } from "pino";
import { searchKnowledgeTool } from "./agent/tools/search-knowledge.js";
import { ToolRegistry } from "./agent/tools/tool-registry.js";
import { JwtTokenVerifier } from "./auth/jwt.js";
import { createPool, databaseUrlFromEnv } from "./db/pool.js";
import { OpenAiEmbeddingProvider } from "./embeddings/openai-embedding-provider.js";
import { createMcpServer } from "./mcp/mcp-server.js";
import { PgKnowledgeChunkRepository } from "./repositories/knowledge-chunk-repository.js";
import { HybridRetriever } from "./retrieval/hybrid-retriever.js";

// 6.1a : le serveur MCP de DeskMind, en local. Le client (Inspector, Claude Code…) LANCE ce fichier
// et lui parle par stdin / stdout. Racine de composition, comme server.ts et worker.ts.

// stdout est réservé au protocole : UN console.log ici casserait la conversation. Les logs partent sur stderr (2).
const logger = pino({ level: process.env.LOG_LEVEL ?? "info" }, pino.destination(2));

// Pas de requête HTTP, donc pas d'en-tête Authorization : le jeton vient du .env. Il est vérifié comme dans l'API.
const auth = await new JwtTokenVerifier(process.env.JWT_SECRET ?? "").verify(process.env.MCP_TOKEN ?? "");

const pool = createPool(databaseUrlFromEnv());
const retriever = new HybridRetriever(new PgKnowledgeChunkRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));
// Un seul outil, en lecture seule. Les outils du client (factures, remboursement) attendent : ils ont besoin d'un ticket.
const tools = new ToolRegistry([searchKnowledgeTool(retriever)], { logger });

serveStdio(() => {
  const server = createMcpServer(tools, auth);
  server.server.onclose = () => void pool.end(); // le client est parti : on rend les connexions, le processus s'arrête
  return server;
});
logger.info({ tenantId: auth.tenantId, role: auth.role }, "Serveur MCP prêt");