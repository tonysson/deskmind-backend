// Usage : npm run kb:import [-- dossier] [--async]       (dossier par défaut : data/kb)
// 5.1b : remplace kb:index. Chaque fichier .md devient un DOCUMENT en base (table knowledge_documents),
// puis il est indexé document par document.
// 5.1c : avec --async, le script ne fait que DÉPOSER les tâches et rend la main : c'est le worker qui indexe.
// C'est exactement ce que fera la route d'import (5.1d). Sans --async (la CI), il indexe lui-même et attend.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import OpenAI from "openai";
import { PgBoss } from "pg-boss";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { PgBossIndexingQueue } from "../src/jobs/indexing-queue.js";
import { parseKnowledgeDocument } from "../src/knowledge/parse-document.js";
import { createLogger } from "../src/observability/logger.js";
import { PgKnowledgeChunkRepository } from "../src/repositories/knowledge-chunk-repository.js";
import { PgKnowledgeDocumentRepository } from "../src/repositories/knowledge-document-repository.js";
import { KnowledgeIngestionService } from "../src/services/knowledge-ingestion-service.js";

const args = process.argv.slice(2);
const async = args.includes("--async");
const dir = args.find((a) => !a.startsWith("--")) ?? "data/kb";
const pool = createPool(databaseUrlFromEnv());
// En mode --async seulement : la file pg-boss (le script devient un PRODUCTEUR).
const boss = async ? new PgBoss({ connectionString: databaseUrlFromEnv(), max: 2 }) : undefined;
const embeddings = new OpenAiEmbeddingProvider(new OpenAI());
const documents = new PgKnowledgeDocumentRepository(pool);
const ingestion = new KnowledgeIngestionService(
  documents,
  new PgKnowledgeChunkRepository(pool),
  () => embeddings, // le script indexe un document à la fois : une seule instance suffit, son total est affiché à la fin
  createLogger({ ...process.env, LOG_LEVEL: "warn" }), // le tableau ci-dessous suffit ; on garde les avertissements
);

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

try {
  const queue = boss ? await PgBossIndexingQueue.create(await boss.start()) : undefined;
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => path.join(e.parentPath, e.name))
    .sort();

  const started = performance.now();
  const counts = { indexed: 0, queued: 0, unchanged: 0, failed: 0 };

  for (const file of files) {
    const name = path.relative(dir, file);
    const content = await readFile(file);

    // Il faut l'id et le tenant pour créer la ligne : on lit l'en-tête une 1re fois ici.
    let id: string;
    let tenantId: string;
    try {
      ({ id, tenantId } = parseKnowledgeDocument(content.toString("utf8").replace(/^\uFEFF/, ""), name));
    } catch (error) {
      counts.failed++;
      console.log(`✗ ${name} : ${error instanceof Error ? error.message : error}`);
      continue;
    }

    const saved = await documents.save({
      id, tenantId, filename: path.basename(file), contentType: "text/markdown",
      content, contentHash: sha256(content), uploadedBy: "kb:import",
    });
    if (!saved.changed && saved.status === "indexed") {
      counts.unchanged++;
      continue; // même fichier, déjà indexé : 0 requête OpenAI
    }

    if (queue) {
      await queue.enqueue(id); // quelques millisecondes : le worker fera le travail
      counts.queued++;
      console.log(`✉ ${id} : en file`);
      continue;
    }

    try {
      const outcome = await ingestion.indexDocument(id);
      if (outcome.status === "indexed") {
        counts.indexed++;
        const r = outcome.report;
        console.log(
          `✓ ${id} : ${outcome.chunkCount} chunks (${r.added} ajoutés, ${r.updated} modifiés, ${r.deleted} supprimés) · ${outcome.tokens} tokens`,
        );
      } else if (outcome.status === "failed") {
        counts.failed++;
        console.log(`✗ ${id} : ${outcome.error}`);
      }
    } catch (error) {
      counts.failed++;
      console.log(`✗ ${id} : ${error instanceof Error ? error.message : error}`);
    }
  }

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(
    `\n${files.length} fichiers · ${counts.indexed} indexés, ${counts.queued} en file, ` +
      `${counts.unchanged} inchangés, ${counts.failed} en échec · ${seconds} s`,
  );
  console.log(`Embeddings : ${embeddings.usage.tokens} tokens, ${embeddings.usage.costUsd?.toFixed(5)} $`);
  if (counts.failed > 0) process.exitCode = 1; // la CI doit voir l'échec
} finally {
  await boss?.stop({ graceful: false }); // un producteur n'a rien en cours : on ferme tout de suite
  await pool.end();
}