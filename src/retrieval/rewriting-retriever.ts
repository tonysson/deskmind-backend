import type { LlmUsage } from "../llm/llm-provider.js";
import type { QueryRewriter } from "./query-rewriter.js";
import type { Retriever, SearchFilter, SearchResult } from "./retriever.js";

const RRF_K = 60; // la même constante que la fusion hybride en SQL (2.7c)

// Ce qu'on veut savoir de chaque réécriture : pour l'éval (coût, durée) et, en 5.6c, pour les logs de /ask.
export interface RewriteInfo {
  queries: string[]; // les requêtes VRAIMENT cherchées (question d'origine comprise si includeOriginal)
  fallback: boolean; // true = la réécriture a échoué : on a cherché avec la question brute
  model: string | null;
  usage: LlmUsage | null;
  rewriteMs: number;
}

export interface RewritingRetrieverOptions {
  // Chercher AUSSI avec la question d'origine. Un filet : si la réécriture se trompe, la question brute
  // garde ses chances. Le prix : une recherche (donc un embedding) de plus.
  includeOriginal: boolean;
  onRewrite?: (info: RewriteInfo) => void;
}

// 5.6b : un Retriever qui ENVELOPPE un autre Retriever (ici l'hybride). Pour l'appelant, rien ne change :
// même interface, même filtre. Dedans : réécrire → chercher chaque requête EN PARALLÈLE → fusionner par RRF.
export class RewritingRetriever implements Retriever {
  readonly mode: string;

  constructor(
    private readonly inner: Retriever,
    private readonly rewriter: Pick<QueryRewriter, "rewrite">,
    private readonly options: RewritingRetrieverOptions,
  ) {
    this.mode = `${inner.mode}-${options.includeOriginal ? "multi" : "rewrite"}`;
  }

  async search(question: string, filter: SearchFilter, k = 5): Promise<SearchResult[]> {
    const started = performance.now();
    let queries: string[];
    let info: Omit<RewriteInfo, "queries" | "rewriteMs">;
    try {
      const result = await this.rewriter.rewrite(question);
      queries = this.options.includeOriginal ? [question, ...result.queries] : result.queries;
      info = { fallback: false, model: result.model, usage: result.usage };
    } catch {
      // « Fail open » : la réécriture est une AMÉLIORATION, pas une porte de sécurité.
      // Sans elle, on retombe sur la recherche d'avant, qui marchait. La question du client ne doit pas échouer pour ça.
      queries = [question];
      info = { fallback: true, model: null, usage: null };
    }
    this.options.onRewrite?.({ ...info, queries, rewriteMs: Math.round(performance.now() - started) });

    // Le FILTRE (tenant, audiences) est le même pour chaque requête : il vient de l'appelant, jamais du LLM.
    const lists = await Promise.all(queries.map((q) => this.inner.search(q, filter, k)));
    return fuseByRank(lists).slice(0, k);
  }
}

// RRF entre plusieurs listes de résultats : un chunk trouvé par plusieurs requêtes passe devant.
// On fusionne des RANGS, pas des scores : chaque requête a son échelle (le même principe qu'en 2.7c).
export function fuseByRank(lists: SearchResult[][]): SearchResult[] {
  const fused = new Map<string, SearchResult>();
  for (const list of lists) {
    list.forEach((result, index) => {
      const score = 1 / (RRF_K + index + 1);
      const current = fused.get(result.chunk.id);
      fused.set(result.chunk.id, { chunk: result.chunk, score: (current?.score ?? 0) + score });
    });
  }
  return [...fused.values()].sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id));
}