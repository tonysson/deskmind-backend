import { createHash } from "node:crypto";
import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import { indexedText } from "../retrieval/retriever.js";
import type { KnowledgeChunk } from "../types/knowledge.js";

export interface IndexReport {
  added: number; // nouveaux : embedding payé
  updated: number; // texte modifié : embedding payé à nouveau
  relabeled: number; // 5.4b-3 : seule l'étiquette (audience, trust) a changé : vecteur gardé, 0 token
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

// 5.4b-3 : l'empreinte du VECTEUR. Un embedding ne dépend que du texte envoyé à OpenAI (titre + section + texte) :
// ni de l'audience, ni de trust. Si elle n'a pas changé (et le modèle non plus), le vecteur en base est encore bon.
export function embeddingHash(chunk: KnowledgeChunk): string {
  return createHash("sha256").update(indexedText(chunk)).digest("hex");
}

// 5.1b : met à jour l'index d'UN document (avant : de toute la base d'un coup).
// On ne paie les embeddings QUE pour les chunks dont le TEXTE est nouveau ou modifié (5.4b-3 : avant, aussi pour
// un simple changement d'étiquette, comme une publication).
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

  // Trois cas par chunk : rien à faire, l'étiquette seulement, ou un nouvel embedding.
  const planned = chunks.map((chunk) => {
    const before = existing.get(chunk.id);
    const hash = contentHash(chunk);
    const vectorHash = embeddingHash(chunk);
    const vectorOk = before !== undefined && before.embeddingHash === vectorHash && before.embeddingModel === embeddings.model;
    const action = vectorOk ? (before.contentHash === hash ? "keep" : "relabel") : "embed";
    return { chunk, hash, vectorHash, before, action };
  });
  const toEmbed = planned.filter((p) => p.action === "embed");
  const toRelabel = planned.filter((p) => p.action === "relabel");

  for (let i = 0; i < toEmbed.length; i += batchSize) {
    const batch = toEmbed.slice(i, i + batchSize);
    const vectors = await embeddings.embedPassages(batch.map(({ chunk }) => indexedText(chunk)));
    await repository.upsert(
      batch.map(({ chunk, hash, vectorHash }, j) => ({
        chunk,
        contentHash: hash,
        embeddingModel: embeddings.model,
        embedding: vectors[j] ?? [],
        embeddingHash: vectorHash,
      })),
    );
  }
  await repository.updateLabels(toRelabel.map(({ chunk, hash }) => ({ chunk, contentHash: hash })));

  const deleted = await repository.deleteDocumentChunksExcept(documentId, chunks.map((c) => c.id));
  const added = toEmbed.filter(({ before }) => before === undefined).length;
  return {
    added,
    updated: toEmbed.length - added,
    relabeled: toRelabel.length,
    unchanged: planned.length - toEmbed.length - toRelabel.length,
    deleted,
  };
}