import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider, LlmUsage } from "../llm/llm-provider.js";
import { buildRewriteMessage, REWRITE_QUERY_SYSTEM } from "../prompts/rewrite-query.js";

// Pas de minItems / maxItems dans le schéma : les sorties structurées ne les acceptent pas toutes.
// La règle « 1 à 3 » est appliquée par NOTRE code, après coup (comme la décision du garde-fou en 5.5b).
const rewriteSchema = z.strictObject({ queries: z.array(z.string()) });
const REWRITE_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(rewriteSchema) };
delete REWRITE_JSON_SCHEMA.$schema;

export const MAX_QUERIES = 3;

export interface RewriteResult {
  queries: string[]; // 1 à 3 requêtes de recherche, dans l'ordre donné par le modèle
  model: string;
  usage: LlmUsage;
  durationMs: number;
}

// 5.6a : la question du client → des requêtes de recherche. Un appel LLM AVANT la recherche :
// il ajoute de la latence et un coût à CHAQUE question. On ne le gardera que si l'éval (5.6b) le justifie.
export class QueryRewriter {
  constructor(private readonly llm: LlmProvider) {}

  async rewrite(question: string): Promise<RewriteResult> {
    const started = performance.now();
    const response = await this.llm.complete({
      operation: "kb.rewrite_query",
      system: REWRITE_QUERY_SYSTEM,
      messages: [{ role: "user", content: buildRewriteMessage(question) }],
      maxTokens: 300, // 3 requêtes courtes : si ça déborde, c'est que le modèle répond au lieu de réécrire
      effort: "low",
      outputSchema: REWRITE_JSON_SCHEMA,
    });
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Réécriture coupée (stopReason=${response.stopReason})`);
    }
    return {
      queries: parseQueries(response.text),
      model: response.model,
      usage: response.usage,
      durationMs: Math.round(performance.now() - started),
    };
  }
}

// Exportée pour les tests. Nettoie ce que le modèle renvoie : espaces, vides, doublons, et au plus 3.
export function parseQueries(text: string): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? "");
  } catch {
    throw new LlmError("invalid_output", `Réécriture en JSON invalide : ${text.slice(0, 80)}`);
  }
  const parsed = rewriteSchema.safeParse(raw);
  if (!parsed.success) throw new LlmError("invalid_output", "Réécriture hors format");
  const seen = new Set<string>();
  const queries = parsed.data.queries
    .map((q) => q.trim().replace(/\s+/g, " "))
    .filter((q) => q.length > 0 && !seen.has(q.toLowerCase()) && seen.add(q.toLowerCase()))
    .slice(0, MAX_QUERIES);
  if (queries.length === 0) throw new LlmError("invalid_output", "Réécriture vide");
  return queries;
}