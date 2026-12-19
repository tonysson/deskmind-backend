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

// L'empreinte de TOUT ce qu'on stocke pour un chunk : le texte indexé ET les champs de sécurité.
// Si elle n'a pas changé, la ligne en base est à jour. Avant la 3.7c, elle ne couvrait que le texte :
// passer un document de "public" à "internal" (ou de fiable à non fiable) ne mettait PAS la base à jour.
export function contentHash(chunk: KnowledgeChunk): string {
  const stored = { text: indexedText(chunk), tenantId: chunk.tenantId, audience: chunk.audience, trust: chunk.trust };
  return createHash("sha256").update(JSON.stringify(stored)).digest("hex");
}

// 5.1b : met à jour l'index d'UN document (avant : de toute la base d'un coup).
// On ne paie les embeddings QUE pour les chunks nouveaux ou modifiés de ce document.
// Idempotent : relancé deux fois (une tâche peut tourner deux fois), le 2e passage ne coûte rien et ne change rien.
export async function indexDocumentChunks(
  documentId: string,
  chunks: KnowledgeChunk[],
  repository: KnowledgeChunkRepository,
  embeddings: EmbeddingProvider,
  batchSize = 100,
): Promise<IndexReport> {
  const foreign = chunks.find((c) => c.documentId !== documentId);
  if (foreign) throw new Error(`Le chunk ${foreign.id} n'appartient pas au document ${documentId}`);

  const existing = await repository.fingerprints(documentId);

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

  const deleted = await repository.deleteDocumentChunksExcept(documentId, chunks.map((c) => c.id));
  const added = toEmbed.filter(({ before }) => before === undefined).length;
  return { added, updated: toEmbed.length - added, unchanged: chunks.length - toEmbed.length, deleted };
}