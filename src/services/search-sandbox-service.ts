import type { AuthContext } from "../auth/auth-context.js";
import type { EmbeddingProvider } from "../embeddings/embedding-provider.js";
import { ForbiddenError } from "../errors.js";
import { canManageKnowledge } from "../policies/knowledge-admin.js";
import type { KnowledgeChunkRepository, ScoredChunk } from "../repositories/knowledge-chunk-repository.js";
import type { SearchFilter } from "../retrieval/retriever.js";

// 5.4c-1 : le BAC À SABLE de la recherche. L'admin tape une question et compare côte à côte
// ce que trouvent les mots (pgkeyword), le sens (pgvector) et la fusion des deux (hybrid, le moteur de /ask).
// C'est l'outil qui répond à « pourquoi le bot n'a pas trouvé la bonne source ? ».

export const SANDBOX_MODES = ["pgkeyword", "pgvector", "hybrid"] as const;
export type SandboxMode = (typeof SANDBOX_MODES)[number];

export interface SandboxHit {
  rank: number; // 1 = le premier résultat
  id: string; // l'id du chunk, ex. « factura/cgv#4 »
  documentId: string;
  title: string;
  section: string;
  excerpt: string; // le début du texte : assez pour reconnaître le chunk
  score: number; // ATTENTION : chaque moteur a SA échelle (ts_rank, cosinus, RRF) : on compare des rangs, pas des scores
}

export interface SandboxModeResult {
  mode: SandboxMode;
  durationMs: number; // la requête SQL seule (l'embedding est compté à part)
  hits: SandboxHit[];
}

export interface SandboxComparison {
  embeddingModel: string;
  embeddingMs: number; // UN appel au modèle d'embeddings, partagé par pgvector et hybrid
  results: SandboxModeResult[];
}

const EXCERPT_CHARS = 240;

function toHit({ chunk, score }: ScoredChunk, index: number): SandboxHit {
  const text = chunk.text.replace(/\s+/g, " ").trim();
  return {
    rank: index + 1,
    id: chunk.id,
    documentId: chunk.documentId,
    title: chunk.title,
    section: chunk.section,
    excerpt: text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}…` : text,
    score,
  };
}

// Mesure la durée d'UNE recherche, même quand plusieurs tournent en même temps.
async function timed(mode: SandboxMode, run: () => Promise<ScoredChunk[]>): Promise<SandboxModeResult> {
  const start = performance.now();
  const chunks = await run();
  return { mode, durationMs: Math.round(performance.now() - start), hits: chunks.map(toHit) };
}

// Le service n'a besoin QUE des 3 recherches : il ne dépend que d'elles (et un test n'a qu'elles à simuler).
export type ChunkSearches = Pick<KnowledgeChunkRepository, "searchByText" | "searchByVector" | "searchHybrid">;

export class SearchSandboxService {
  constructor(
    private readonly repository: ChunkSearches,
    private readonly embeddings: EmbeddingProvider,
  ) {}

  // On appelle le REPOSITORY directement (pas les 3 Retriever) : un Retriever calcule son propre embedding,
  // pgvector et hybrid paieraient donc DEUX fois la même question. Ici : un embedding, réutilisé.
  async compare(auth: AuthContext, query: string, filter: SearchFilter, k = 5): Promise<SandboxComparison> {
    if (!canManageKnowledge(auth)) throw new ForbiddenError("Réservé aux admins de la base de connaissances");

    const start = performance.now();
    const [vector] = await this.embeddings.embedQueries([query]);
    const embeddingMs = Math.round(performance.now() - start);
    if (!vector) throw new Error("le modèle d'embeddings n'a renvoyé aucun vecteur");

    const { tenantId, audiences } = filter;
    const model = this.embeddings.model;
    // Les 3 requêtes SQL partent EN MÊME TEMPS : on attend la plus lente, pas la somme des trois.
    // Les 3 appliquent le même filtre de sécurité que /ask (tenant, audience, trust = trusted).
    const results = await Promise.all([
      timed("pgkeyword", () => this.repository.searchByText(query, tenantId, audiences, k)),
      timed("pgvector", () => this.repository.searchByVector(vector, model, tenantId, audiences, k)),
      timed("hybrid", () => this.repository.searchHybrid({ query, vector, embeddingModel: model, tenantId, audiences, k })),
    ]);
    return { embeddingModel: model, embeddingMs, results };
  }
}