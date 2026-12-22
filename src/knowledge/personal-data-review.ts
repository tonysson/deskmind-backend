import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider, LlmUsage } from "../llm/llm-provider.js";
import { estimateCostUsd } from "../llm/pricing.js";
import { buildReviewMessage, REVIEW_CHUNKS_SYSTEM } from "../prompts/review-chunks.js";
import type { DocumentReview } from "../repositories/knowledge-document-repository.js";
import type { KnowledgeChunk } from "../types/knowledge.js";
import { detectPersonalData, maskPersonalData } from "./detect-personal-data.js";

const reviewSchema = z.strictObject({
  flags: z.array(z.strictObject({ chunkId: z.string(), reason: z.string() })),
});
const REVIEW_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(reviewSchema) };
delete REVIEW_JSON_SCHEMA.$schema;

// ≈ 15 000 caractères ≈ 4 000 tokens par appel : assez de contexte pour comprendre un passage,
// assez peu pour que le modèle lise VRAIMENT chaque ligne (une fenêtre énorme, il survole).
export const REVIEW_WINDOW_CHARS = 15_000;
const CONCURRENCY = 3; // un PDF de 200 pages ≈ 40 fenêtres : 3 en parallèle, sans saturer la limite du fournisseur

// Des chunks CONSÉCUTIFS, regroupés jusqu'à maxChars. Un chunk n'est jamais coupé (il fait 1 200 car. max,
// sauf un grand tableau) : un chunk plus long que la fenêtre forme sa propre fenêtre.
export function windowChunks<T extends { text: string }>(chunks: T[], maxChars = REVIEW_WINDOW_CHARS): T[][] {
  const windows: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const chunk of chunks) {
    if (current.length > 0 && size + chunk.text.length > maxChars) {
      windows.push(current);
      current = [];
      size = 0;
    }
    current.push(chunk);
    size += chunk.text.length;
  }
  if (current.length > 0) windows.push(current);
  return windows;
}

// 5.5d : la LECTURE COMPLÈTE (option B choisie par Teyi). Elle ne refuse JAMAIS : elle signale.
// Pourquoi pas un refus ? Plus le LLM lit de fenêtres, plus il a d'occasions de se tromper : en mode refus,
// un document de 200 pages serait refusé pour un faux positif. En mode signalement, l'humain tranche.
export class PersonalDataReviewer {
  constructor(private readonly llm: LlmProvider) {}

  async review(filename: string, chunks: KnowledgeChunk[]): Promise<DocumentReview> {
    const windows = windowChunks(chunks);
    const results: { flags: DocumentReview["flags"]; model: string; usage: LlmUsage }[] = [];
    // Un petit « pool » : CONCURRENCY fenêtres en cours au maximum. L'ordre des résultats ne compte pas.
    let next = 0;
    const worker = async () => {
      while (next < windows.length) {
        const window = windows[next++]!;
        results.push(await this.reviewWindow(filename, window));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, windows.length) }, worker));

    // Dans l'ordre du document (le n° après « # »), pour que l'admin les lise de haut en bas.
    const position = new Map(chunks.map((c, i) => [c.id, i]));
    const flags = results.flatMap((r) => r.flags).sort((a, b) => position.get(a.chunkId)! - position.get(b.chunkId)!);
    const inputTokens = results.reduce((sum, r) => sum + r.usage.inputTokens, 0);
    const outputTokens = results.reduce((sum, r) => sum + r.usage.outputTokens, 0);
    const model = results[0]?.model ?? null;
    return {
      status: "done",
      flags,
      windows: windows.length,
      model,
      inputTokens,
      outputTokens,
      costUsd: model ? (estimateCostUsd(model, { inputTokens, outputTokens }) ?? null) : 0,
    };
  }

  private async reviewWindow(filename: string, window: KnowledgeChunk[]) {
    // Défense en profondeur, comme en 5.5b : le document a été accepté (aucune donnée repérable),
    // mais on masque quand même. Si une règle change un jour, rien de repérable ne part chez le fournisseur.
    const masked = window.map((c) => ({ id: c.id, section: c.section, text: maskPersonalData(c.text, detectPersonalData(c.text)) }));
    const response = await this.llm.complete({
      operation: "kb.review_chunks",
      system: REVIEW_CHUNKS_SYSTEM,
      messages: [{ role: "user", content: buildReviewMessage(filename, masked) }],
      maxTokens: 1500,
      effort: "low",
      outputSchema: REVIEW_JSON_SCHEMA,
    });
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Relecture coupée (stopReason=${response.stopReason})`);
    }
    const parsed = reviewSchema.safeParse(safeJson(response.text));
    if (!parsed.success) throw new LlmError("invalid_output", "Relecture hors format");
    // Comme les citations de /ask (2.8) : on ne garde que les ids de CETTE fenêtre. Un id inventé,
    // ou recopié d'un texte piégé, est ignoré. Et un chunk signalé deux fois ne compte qu'une fois.
    const allowed = new Set(window.map((c) => c.id));
    const seen = new Set<string>();
    const flags = parsed.data.flags.filter((f) => allowed.has(f.chunkId) && !seen.has(f.chunkId) && seen.add(f.chunkId));
    return { flags, model: response.model, usage: response.usage };
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? "");
  } catch {
    return null;
  }
}