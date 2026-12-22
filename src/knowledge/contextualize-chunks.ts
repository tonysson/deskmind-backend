import { createHash } from "node:crypto";
import { LlmError } from "../llm/llm-error.js";
import { CONTEXT_PROMPT_VERSION } from "../prompts/contextualize-chunk.js";
import type { IndexedFingerprint } from "../repositories/knowledge-chunk-repository.js";
import type { KnowledgeChunk, KnowledgeDocument } from "../types/knowledge.js";
import type { ChunkContextualizer } from "./chunk-contextualizer.js";

export interface ContextReport {
  generated: number; // contextes écrits par le LLM à ce passage (payés)
  reused: number; // repris de la base : rien n'a changé (0 appel)
  failed: boolean; // true = le LLM a échoué : les chunks sans contexte sont indexés quand même (fail open)
  error?: string; // la CAUSE de l'échec (leçon de la 5.7c : un repli silencieux est un défaut)
  inputTokens: number; // hors cache
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  durationMs: number;
}

// 5.7e : l'empreinte de ce qui PRODUIT le contexte. Il dépend du document ENTIER (pas seulement du chunk)
// et du prompt. Si rien de tout ça n'a changé, le contexte en base est encore bon : on le réutilise.
// C'est ce qui fait qu'une PUBLICATION reste à 0 appel LLM et 0 token d'embedding (comme en 5.4b-3) :
// un LLM réécrirait un contexte un peu différent, donc un texte indexé différent, donc un nouvel embedding.
export function contextHash(doc: Pick<KnowledgeDocument, "content">, chunk: KnowledgeChunk): string {
  return createHash("sha256").update(JSON.stringify({ v: CONTEXT_PROMPT_VERSION, doc: doc.content, chunk: chunk.text })).digest("hex");
}

// Ajoute un contexte à chaque chunk : repris de la base si possible, sinon écrit par le LLM.
// Le LLM en échec ne bloque PAS l'indexation : le chunk est indexé sans contexte (comme avant la 5.7),
// et sera recontextualisé à la prochaine indexation (son contextHash manquant ne correspondra pas).
// contextualizer null (pas de LLM, ou le faux LLM) : on REPREND seulement les contextes encore valables.
// Sinon, réindexer sans LLM effacerait les contextes… et repaierait tous les embeddings.
export async function contextualizeChunks(
  doc: KnowledgeDocument,
  chunks: KnowledgeChunk[],
  existing: Map<string, IndexedFingerprint>,
  contextualizer: Pick<ChunkContextualizer, "contextualize"> | null,
): Promise<{ chunks: KnowledgeChunk[]; report: ContextReport }> {
  // 5.7f : un document d'UN seul chunk n'a rien à situer : le chunk EST le document (titre et section sont déjà
  // indexés). Le LLM n'a alors qu'à paraphraser, et il le fait mal (2 réponses inutilisables sur 8 en 5.7f).
  if (chunks.length <= 1) {
    return {
      chunks,
      report: { generated: 0, reused: 0, failed: false, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, durationMs: 0 },
    };
  }
  const planned = chunks.map((chunk) => {
    const hash = contextHash(doc, chunk);
    const before = existing.get(chunk.id);
    const reuse = before?.contextHash === hash && before.context ? before.context : null;
    return { chunk, hash, reuse };
  });
  const targets = new Set(planned.filter((p) => p.reuse === null).map((p) => p.chunk.id));
  const report: ContextReport = {
    generated: 0, reused: planned.length - targets.size, failed: false,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, durationMs: 0,
  };

  let written = new Map<string, string>();
  if (targets.size > 0 && contextualizer) {
    try {
      const result = await contextualizer.contextualize(doc, chunks, targets);
      written = result.contexts;
      Object.assign(report, {
        generated: written.size,
        inputTokens: result.usage.inputTokens + result.usage.cacheWriteTokens,
        outputTokens: result.usage.outputTokens,
        cacheReadTokens: result.usage.cacheReadTokens,
        costUsd: result.costUsd,
        durationMs: result.durationMs,
      });
    } catch (error) {
      // Fail open : le contexte AMÉLIORE la recherche, il ne doit pas bloquer l'indexation.
      report.failed = true;
      report.error = error instanceof LlmError ? error.kind : "unknown";
    }
  }

  return {
    chunks: planned.map(({ chunk, hash, reuse }) => {
      const context = reuse ?? written.get(chunk.id);
      return context ? { ...chunk, context, contextHash: hash } : chunk;
    }),
    report,
  };
}