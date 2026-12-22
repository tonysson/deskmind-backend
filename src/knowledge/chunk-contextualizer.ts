import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider, LlmUsage } from "../llm/llm-provider.js";
import { estimateCostUsd } from "../llm/pricing.js";
import { buildChunkBlock, buildDocumentBlock, CONTEXTUALIZE_CHUNK_SYSTEM } from "../prompts/contextualize-chunk.js";
import type { KnowledgeChunk } from "../types/knowledge.js";
import { detectPersonalData, maskPersonalData } from "./detect-personal-data.js";

const CONCURRENCY = 5;
// Au-delà (≈ 15 000 tokens), on n'envoie plus le document entier mais les chunks VOISINS (voir documentFor).
export const MAX_DOCUMENT_CHARS = 60_000;

export interface ContextualizeResult {
  contexts: Map<string, string>; // id du chunk → contexte
  model: string | null; // null : aucun appel (aucun chunk)
  usage: Required<LlmUsage>; // totaux, cache compris
  costUsd: number;
  durationMs: number;
}

// 5.7d : un appel LLM PAR CHUNK, avec le document entier. Rien n'est branché ici : on regarde d'abord (context:try).
export class ChunkContextualizer {
  constructor(private readonly llm: LlmProvider) {}

  // 5.7e : targets = les ids des chunks à contextualiser (absent = tous). Les AUTRES chunks restent utiles :
  // pour un document long, ce sont les voisins envoyés à la place du document entier.
  async contextualize(
    document: { title: string; content: string },
    chunks: KnowledgeChunk[],
    targets?: ReadonlySet<string>,
  ): Promise<ContextualizeResult> {
    const started = performance.now();
    const contexts = new Map<string, string>();
    const usage: Required<LlmUsage> = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    let model: string | null = null;

    const run = async (index: number) => {
      const chunk = chunks[index]!;
      const response = await this.llm.complete({
        operation: "kb.contextualize_chunk",
        system: CONTEXTUALIZE_CHUNK_SYSTEM,
        messages: [
          {
            role: "user",
            content: [
              // Bloc 1 : le document, IDENTIQUE pour tous les chunks → mis en cache (relu à 0,1 × le prix).
              { type: "text", text: buildDocumentBlock(document.title, mask(documentFor(document.content, chunks, index))), cache: true },
              // Bloc 2 : ce qui change à chaque appel.
              { type: "text", text: buildChunkBlock(chunk.section, mask(chunk.text)) },
            ],
          },
        ],
        maxTokens: 200, // 60 mots ≈ 100 tokens : au-delà, le modèle résume au lieu de situer
        effort: "low",
      });
      const context = response.text.trim();
      if (response.stopReason !== "end_turn" || context === "") {
        throw new LlmError("invalid_output", `Contexte coupé ou vide pour ${chunk.id} (stopReason=${response.stopReason})`);
      }
      contexts.set(chunk.id, context);
      model = response.model;
      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;
      usage.cacheWriteTokens += response.usage.cacheWriteTokens ?? 0;
      usage.cacheReadTokens += response.usage.cacheReadTokens ?? 0;
    };

    const indexes = chunks.flatMap((c, i) => (!targets || targets.has(c.id) ? [i] : []));
    if (indexes.length > 0) {
      // Le 1er chunk SEUL : il ÉCRIT le document dans le cache. Lancés tous ensemble, les premiers appels
      // partiraient avant que le cache existe, et paieraient chacun le document au prix fort.
      await run(indexes[0]!);
      // Puis les autres, CONCURRENCY à la fois : ils RELISENT le cache.
      let next = 1;
      const worker = async () => {
        while (next < indexes.length) await run(indexes[next++]!);
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, indexes.length - 1) }, worker));
    }

    return {
      contexts,
      model,
      usage,
      costUsd: model ? (estimateCostUsd(model, usage) ?? 0) : 0,
      durationMs: Math.round(performance.now() - started),
    };
  }
}

// Le document à envoyer pour le chunk n° index. En entier s'il n'est pas trop long : c'est alors le MÊME texte
// pour tous les chunks, donc le cache sert. Sinon, les chunks voisins (avant/après) jusqu'à la limite :
// le cache ne sert plus, mais on ne dépasse pas la fenêtre du modèle (le cas des PDF de 200 pages).
export function documentFor(content: string, chunks: KnowledgeChunk[], index: number, maxChars = MAX_DOCUMENT_CHARS): string {
  if (content.length <= maxChars) return content;
  let from = index;
  let to = index;
  let size = chunks[index]!.text.length;
  while (from > 0 || to < chunks.length - 1) {
    const before = from > 0 ? chunks[from - 1]!.text.length : Infinity;
    const after = to < chunks.length - 1 ? chunks[to + 1]!.text.length : Infinity;
    const grow = Math.min(before, after);
    if (size + grow > maxChars) break;
    if (before <= after) from--;
    else to++;
    size += grow;
  }
  return chunks.slice(from, to + 1).map((c) => c.text).join("\n\n");
}

// Défense en profondeur, comme la classification (5.5b) et la relecture (5.5d) : rien de repérable ne part au LLM.
function mask(text: string): string {
  return maskPersonalData(text, detectPersonalData(text));
}