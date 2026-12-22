import type pg from "pg";
import { toSql } from "pgvector/pg";
import type { Audience, KnowledgeChunk, Trust } from "../types/knowledge.js";

// Ce qu'on stocke pour un chunk : le chunk, son empreinte, et le vecteur avec le modèle qui l'a produit.
export interface StoredChunk {
  chunk: KnowledgeChunk;
  contentHash: string;
  embeddingModel: string;
  embedding: number[];
  embeddingHash?: string; // 5.4b-3 : l'empreinte du texte qui a produit `embedding` (absente dans de vieux tests)
}

// Ce qui est déjà en base, pour savoir quoi recalculer.
export interface IndexedFingerprint {
  contentHash: string;
  embeddingModel: string;
  embeddingHash: string | null; // 5.4b-3 : null = chunk indexé avant la migration (on ne sait pas : on ré-embedde)
  context: string | null; // 5.7e : le contexte en base, réutilisé si contextHash n'a pas changé
  contextHash: string | null;
}

// 5.4b-3 : changer l'étiquette d'un chunk (audience, trust) SANS toucher à son vecteur.
export interface ChunkLabels {
  chunk: KnowledgeChunk;
  contentHash: string; // la nouvelle empreinte de la ligne
}

export interface ScoredChunk {
  chunk: KnowledgeChunk;
  score: number;
}

// 5.4a : un chunk tel que l'explorateur le montre, avec sa PLACE dans le document (0, 1, 2…).
export interface PositionedChunk {
  chunk: KnowledgeChunk;
  position: number;
}

export interface DocumentChunksPage {
  chunks: PositionedChunk[]; // limit + 1 au plus : l'appelant sait ainsi s'il y a une suite
  total: number;
}

// Le contrat : l'indexeur et la recherche en dépendent, pas de PostgreSQL directement.
export interface KnowledgeChunkRepository {
  // 5.1b : tout se fait PAR DOCUMENT. Indexer un document ne touche jamais les chunks des autres.
  fingerprints(documentId: string): Promise<Map<string, IndexedFingerprint>>;
  upsert(rows: StoredChunk[]): Promise<void>;
  updateLabels(rows: ChunkLabels[]): Promise<void>; // 5.4b-3 : 0 token
  deleteDocumentChunksExcept(documentId: string, keepIds: string[]): Promise<number>;
  searchByVector(
    vector: number[],
    embeddingModel: string,
    tenantId: string,
    audiences: Audience[],
    k: number,
  ): Promise<ScoredChunk[]>;
  searchByText(query: string, tenantId: string, audiences: Audience[], k: number): Promise<ScoredChunk[]>;
  searchHybrid(params: HybridSearchParams): Promise<ScoredChunk[]>;
  // 5.4a : les chunks d'UN document, dans l'ordre du texte, TOUS (fiables ou non) : c'est l'outil de relecture de l'admin.
  listByDocument(documentId: string, tenantId: string, afterPosition: number, limit: number): Promise<DocumentChunksPage>;
}

export interface HybridSearchParams {
  query: string; // la question en texte, pour la recherche par mots
  vector: number[]; // la même question en vecteur, pour la recherche par le sens
  embeddingModel: string;
  tenantId: string;
  audiences: Audience[];
  k: number; // nombre de résultats finaux
  candidates?: number; // combien de candidats chaque recherche propose avant la fusion (défaut 50)
  rrfK?: number; // la constante de RRF (défaut 60, la valeur de l'article d'origine)
}

interface ChunkRow {
  id: string;
  document_id: string;
  tenant_id: string;
  audience: Audience;
  trust: Trust;
  title: string;
  section: string;
  text: string;
  context: string | null; // 5.7e
  score: number;
}

function toScoredChunk(r: ChunkRow): ScoredChunk {
  return {
    chunk: {
      id: r.id, documentId: r.document_id, tenantId: r.tenant_id, audience: r.audience, trust: r.trust,
      title: r.title, section: r.section, text: r.text,
      ...(r.context ? { context: r.context } : {}), // 5.7e : le reranker et l'explorateur le lisent
    },
    score: Number(r.score),
  };
}

const COLUMNS = [
  "id", "document_id", "tenant_id", "audience", "trust", "title", "section", "text",
  "content_hash", "embedding_model", "embedding", "embedding_hash", "context", "context_hash",
];

// Un `pg.Pool` en production. Tout objet qui sait faire `query` convient (un client unique, en test).
type Queryable = Pick<pg.Pool, "query">;

export class PgKnowledgeChunkRepository implements KnowledgeChunkRepository {
  constructor(private readonly db: Queryable) {}

  async fingerprints(documentId: string): Promise<Map<string, IndexedFingerprint>> {
    const { rows } = await this.db.query<{
      id: string; content_hash: string; embedding_model: string; embedding_hash: string | null; context: string | null; context_hash: string | null;
    }>(
      "SELECT id, content_hash, embedding_model, embedding_hash, context, context_hash FROM knowledge_chunks WHERE document_id = $1",
      [documentId],
    );
    return new Map(
      rows.map((r) => [
        r.id,
        { contentHash: r.content_hash, embeddingModel: r.embedding_model, embeddingHash: r.embedding_hash, context: r.context, contextHash: r.context_hash },
      ]),
    );
  }

  // UNE requête par lot : soit tout le lot est écrit, soit rien (une requête SQL est atomique).
  // ON CONFLICT : insère le chunk s'il est nouveau, le met à jour s'il existe déjà (« upsert »).
  async upsert(rows: StoredChunk[]): Promise<void> {
    if (rows.length === 0) return;
    const params: unknown[] = [];
    const tuples = rows.map(({ chunk, contentHash, embeddingModel, embedding, embeddingHash }) => {
      const values = [
        chunk.id, chunk.documentId, chunk.tenantId, chunk.audience, chunk.trust, chunk.title, chunk.section, chunk.text,
        contentHash, embeddingModel, toSql(embedding), embeddingHash ?? null, chunk.context ?? null, chunk.contextHash ?? null,
      ];
      // Chaque valeur devient un paramètre numéroté ($1, $2, …) : jamais de concaténation de texte.
      const placeholders = values.map((value) => "$" + params.push(value));
      return `(${placeholders.join(", ")})`;
    });
    const updates = COLUMNS.filter((c) => c !== "id").map((c) => `${c} = EXCLUDED.${c}`);
    await this.db.query(
      `INSERT INTO knowledge_chunks (${COLUMNS.join(", ")})
       VALUES ${tuples.join(", ")}
       ON CONFLICT (id) DO UPDATE SET ${updates.join(", ")}, indexed_at = now()`,
      params,
    );
  }

  // 5.4b-3 : l'étiquette change (publication, audience), le texte non : on garde le vecteur, 0 appel à OpenAI.
  // Une requête par chunk, dans l'ordre : un document a quelques dizaines de chunks, et seule une publication passe ici.
  async updateLabels(rows: ChunkLabels[]): Promise<void> {
    for (const { chunk, contentHash } of rows) {
      await this.db.query(
        `UPDATE knowledge_chunks SET audience = $2, trust = $3, content_hash = $4, indexed_at = now()
          WHERE id = $1 AND tenant_id = $5`,
        [chunk.id, chunk.audience, chunk.trust, contentHash, chunk.tenantId],
      );
    }
  }

  // Les chunks qui ont disparu DE CE DOCUMENT (section supprimée) sortent de l'index.
  // Avant la 5.1b : « supprime tout ce qui n'est pas dans la liste », sur TOUTE la table.
  // Importer un seul document aurait effacé tous les autres.
  async deleteDocumentChunksExcept(documentId: string, keepIds: string[]): Promise<number> {
    const { rowCount } = await this.db.query(
      "DELETE FROM knowledge_chunks WHERE document_id = $1 AND NOT (id = ANY($2::text[]))",
      [documentId, keepIds],
    );
    return rowCount ?? 0;
  }

  // 5.4a : la place d'un chunk = le nombre après « # » dans son id (« …#10 » → 10).
  // On trie sur ce NOMBRE : trier le texte de l'id mettrait « #10 » avant « #2 ».
  // Pagination par curseur sur la place : « les chunks APRÈS la place 19 ». Pas de filtre audience ni trust :
  // l'admin doit voir aussi ce qui n'est pas encore publié (c'est ce qu'il relit). Le tenant, lui, est toujours filtré.
  async listByDocument(documentId: string, tenantId: string, afterPosition: number, limit: number): Promise<DocumentChunksPage> {
    const [page, count] = await Promise.all([
      this.db.query<ChunkRow & { position: number }>(
        `SELECT id, document_id, tenant_id, audience, trust, title, section, text, context, 0 AS score, position
           FROM (SELECT id, document_id, tenant_id, audience, trust, title, section, text, context,
                        substring(id FROM '#([0-9]+)$')::int AS position
                   FROM knowledge_chunks
                  WHERE document_id = $1 AND tenant_id = $2) c
          WHERE position > $3
          ORDER BY position
          LIMIT $4`,
        [documentId, tenantId, afterPosition, limit + 1],
      ),
      this.db.query<{ total: string }>(
        "SELECT count(*) AS total FROM knowledge_chunks WHERE document_id = $1 AND tenant_id = $2",
        [documentId, tenantId],
      ),
    ]);
    return {
      chunks: page.rows.map((r) => ({ chunk: toScoredChunk(r).chunk, position: Number(r.position) })),
      total: Number(count.rows[0]?.total ?? 0),
    };
  }

  // 4.4b : UN chunk par son id, pour montrer l'extrait d'une source citée. MÊME filtre que les recherches :
  // un id deviné (autre tenant, document interne, document non fiable) donne « introuvable », jamais le texte.
  async findById(id: string, tenantId: string, audiences: Audience[]): Promise<KnowledgeChunk | null> {
    const { rows } = await this.db.query<ChunkRow>(
      `SELECT id, document_id, tenant_id, audience, trust, title, section, text, context, 0 AS score
         FROM knowledge_chunks
        WHERE id = $1
          AND tenant_id = $2
          AND audience = ANY($3::text[])
          AND trust = 'trusted'`,
      [id, tenantId, audiences],
    );
    const row = rows[0];
    return row ? toScoredChunk(row).chunk : null;
  }

  async searchByVector(
    vector: number[],
    embeddingModel: string,
    tenantId: string,
    audiences: Audience[],
    k: number,
  ): Promise<ScoredChunk[]> {
    const { rows } = await this.db.query<ChunkRow>(
      `SELECT id, document_id, tenant_id, audience, trust, title, section, text, context,
              1 - (embedding <=> $1::vector) AS score   -- distance cosinus → similarité
         FROM knowledge_chunks
        WHERE tenant_id = $2                            -- la sécurité d'abord, dans la même requête
          AND audience = ANY($3::text[])
          AND trust = 'trusted'                         -- jamais de texte non fiable devant le modèle
          AND embedding_model = $4                      -- ne comparer que des vecteurs du même modèle
        ORDER BY embedding <=> $1::vector               -- du plus proche au plus loin
        LIMIT $5`,
      [toSql(vector), tenantId, audiences, embeddingModel, k],
    );
    return rows.map(toScoredChunk);
  }

  // Recherche par MOTS, faite par PostgreSQL : racines françaises sans accents (config french_unaccent).
  // On relie les mots de la question par OU : un passage contient rarement TOUS les mots d'une question.
  async searchByText(query: string, tenantId: string, audiences: Audience[], k: number): Promise<ScoredChunk[]> {
    const { rows } = await this.db.query<ChunkRow>(
      // 1. plainto_tsquery : la question → racines sans accents reliées par ET ('prelev' & 'rembours').
      // 2. replace : ET → OU.  3. to_tsquery('simple') relit le texte SANS re-raciniser
      //    (avec 'french_unaccent', 'rembours' deviendrait 'rembour' et ne correspondrait plus à rien).
      `WITH q AS (
         SELECT to_tsquery('simple', replace(plainto_tsquery('french_unaccent', $1)::text, ' & ', ' | ')) AS query
       )
       SELECT id, document_id, tenant_id, audience, trust, title, section, text, context,
              ts_rank(search_vector, q.query) AS score   -- fréquence des racines, pondérée A (titre) / B (texte)
         FROM knowledge_chunks, q
        WHERE tenant_id = $2                     -- la sécurité d'abord, comme pour les vecteurs
          AND audience = ANY($3::text[])
          AND trust = 'trusted'                  -- jamais de texte non fiable devant le modèle
          AND search_vector @@ q.query           -- au moins une racine de la question
        ORDER BY score DESC, id                  -- id : un ordre stable en cas d'égalité
        LIMIT $4`,
      [query, tenantId, audiences, k],
    );
    return rows.map(toScoredChunk);
  }

  // Recherche HYBRIDE en UNE requête : les deux classements (sens + mots) sont fusionnés par RRF.
  // RRF (Reciprocal Rank Fusion) : score = 1/(rrfK + rang_vecteur) + 1/(rrfK + rang_mots).
  // On fusionne des RANGS, pas des scores : un cosinus (0.37) et un ts_rank (0.16) ne sont pas comparables.
  async searchHybrid({
    query, vector, embeddingModel, tenantId, audiences, k, candidates = 50, rrfK = 60,
  }: HybridSearchParams): Promise<ScoredChunk[]> {
    const { rows } = await this.db.query<ChunkRow>(
      `WITH allowed AS (                              -- la sécurité d'abord, UNE fois pour les deux recherches
         SELECT * FROM knowledge_chunks
          WHERE tenant_id = $3 AND audience = ANY($4::text[])
            AND trust = 'trusted'                      -- jamais de texte non fiable devant le modèle
       ),
       q AS (
         SELECT to_tsquery('simple', replace(plainto_tsquery('french_unaccent', $2)::text, ' & ', ' | ')) AS query
       ),
       by_vector AS (                                 -- classement n°1 : par le sens
         SELECT id, row_number() OVER (ORDER BY embedding <=> $1::vector, id) AS rank
           FROM allowed
          WHERE embedding_model = $5
          ORDER BY embedding <=> $1::vector, id
          LIMIT $6
       ),
       by_text AS (                                   -- classement n°2 : par les mots
         SELECT id, row_number() OVER (ORDER BY ts_rank(search_vector, q.query) DESC, id) AS rank
           FROM allowed, q
          WHERE search_vector @@ q.query
          ORDER BY ts_rank(search_vector, q.query) DESC, id
          LIMIT $6
       ),
       fused AS (                                     -- FULL JOIN : un chunk trouvé par une seule recherche compte aussi
         SELECT id,
                coalesce(1.0 / ($7 + v.rank), 0) + coalesce(1.0 / ($7 + t.rank), 0) AS score
           FROM by_vector v FULL OUTER JOIN by_text t USING (id)
       )
       SELECT c.id, c.document_id, c.tenant_id, c.audience, c.trust, c.title, c.section, c.text, c.context, f.score
         FROM fused f JOIN allowed c USING (id)
        ORDER BY f.score DESC, c.id
        LIMIT $8`,
      [toSql(vector), query, tenantId, audiences, embeddingModel, candidates, rrfK, k],
    );
    return rows.map(toScoredChunk);
  }
}