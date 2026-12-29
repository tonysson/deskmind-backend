// 9.3a : npm run tickets:similar -- "Mon export PDF ne marche pas" [factura|stocky]
// Montre les tickets clos les plus proches, avec leur score. Aucun appel au LLM, seulement des embeddings.
import OpenAI from "openai";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { PgTicketMemoryRepository } from "../src/repositories/ticket-memory-repository.js";
import { TicketMemoryService } from "../src/services/ticket-memory-service.js";

const [message, tenantId = "factura"] = process.argv.slice(2);
if (!message) throw new Error('Donne un message : npm run tickets:similar -- "ton message" [factura|stocky]');

const pool = createPool(databaseUrlFromEnv());
const memory = new TicketMemoryService(new PgTicketMemoryRepository(pool), new OpenAiEmbeddingProvider(new OpenAI()));
try {
  // Le même travail que le worker : pratique quand il n'est pas lancé.
  console.log(`${await memory.rememberClosed()} ticket(s) clos mémorisé(s).`);

  for (const ticket of await memory.findSimilar(tenantId, { subject: "", body: message })) {
    console.log(`\n${ticket.score.toFixed(3)}  ${ticket.ticketId}  ${ticket.subject}  (clos le ${ticket.closedAt.slice(0, 10)})`);
    console.log(`       ${ticket.resolution}`);
  }
} finally {
  await pool.end();
}