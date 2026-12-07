import { createHash } from "node:crypto";
import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import { indexedText } from "../retrieval/retriever.js";
import type { KnowledgeChunk } from "../types/knowledge.js";

export interface IndexReport {
  added: number;
  updated: number;
  unchanged: number;
  deleted: number;
}

// L'empreinte du texte qu'on envoie au modèle : si elle n'a pas changé, le vecteur non plus.
export function contentHash(chunk: KnowledgeChunk): string {
  return createHash("sha256").update(indexedText(chunk)).digest("hex");
}

// Met l'index en base à jour. On ne paie les embeddings QUE pour les chunks nouveaux ou modifiés.
// Relancer l'indexation ne change rien si les documents n'ont pas bougé : l'opération est idempotente.
export async function indexKnowledgeBase(
  chunks: KnowledgeChunk[],
  repository: KnowledgeChunkRepository,
  embeddings: EmbeddingProvider,
  batchSize = 100,
): Promise<IndexReport> {
  const existing = await repository.fingerprints();

  const toEmbed = chunks
    .map((chunk) => ({ chunk, hash: contentHash(chunk), before: existing.get(chunk.id) }))
    .filter(({ hash, before }) => before?.contentHash !== hash || before.embeddingModel !== embeddings.model);

  for (let i = 0; i < toEmbed.length; i += batchSize) {
    const batch = toEmbed.slice(i, i + batchSize);
    const vectors = await embeddings.embedPassages(batch.map(({ chunk }) => indexedText(chunk)));
    await repository.upsert(
      batch.map(({ chunk, hash }, j) => ({
        chunk,
        contentHash: hash,
        embeddingModel: embeddings.model,
        embedding: vectors[j] ?? [],
      })),
    );
  }

  const deleted = await repository.deleteAllExcept(chunks.map((c) => c.id));
  const added = toEmbed.filter(({ before }) => before === undefined).length;
  return { added, updated: toEmbed.length - added, unchanged: chunks.length - toEmbed.length, deleted };
}