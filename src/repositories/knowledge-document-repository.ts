import type pg from "pg";
import type { PersonalDataKind } from "../knowledge/detect-personal-data.js";
import type { DocumentMetadata } from "../types/knowledge.js";
import type { PageDirection, PageKey } from "../types/page.js";
import type { ContextReport } from "../knowledge/contextualize-chunks.js";

// 5.1b : la vie d'un document importé.
//   queued      → déposé, en attente d'indexation
//   processing  → en cours (découpe + embeddings)
//   indexed     → ses chunks sont en base et cherchables
//   failed      → l'indexation a échoué ; `error` dit pourquoi
//   rejected    → 5.5c : lu, puis REFUSÉ par le garde-fou d'import ; `rejection` dit pourquoi. Rien n'est indexé.
export const DOCUMENT_STATUSES = ["queued", "processing", "indexed", "failed", "rejected"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

// 5.3c : + les PDF.
export type DocumentContentType = "text/markdown" | "application/pdf";

// 5.1d-2 : d'où vient le document. "repository" = Git + kb:import (relu en revue de code) ;
// "upload" = l'écran d'admin, non fiable tant qu'un AUTRE admin ne l'a pas publié.
export type DocumentOrigin = "repository" | "upload";

// 5.4b-2 : ce qu'a fait le DERNIER passage du worker sur ce document.
export interface IndexRun {
  added: number; // chunks nouveaux (embeddings payés)
  updated: number; // chunks modifiés (embeddings payés à nouveau)
  relabeled?: number; // 5.4b-3 : étiquette seule changée (vecteur gardé, 0 token). Absent des rapports d'avant.
  unchanged: number; // chunks identiques (rien payé)
  deleted: number; // chunks disparus
  tokens: number; // tokens d'embeddings consommés par CE passage
  costUsd: number | null; // null = prix inconnu pour ce modèle
  durationMs: number;
  embeddingModel: string;
  context?: ContextReport; // 5.7e : les contextes écrits ou repris à ce passage (absent avant la 5.7e)
}

// 5.5c : pourquoi le garde-fou a refusé le document. Deux formes, selon l'étape qui a dit non.
// Ce qui est montré à l'admin : des TYPES et des COMPTES, des exemples masqués. Jamais une donnée en clair.
export type DocumentRejection =
  | {
      stage: "personal_data"; // 1re étape : règles locales, sur TOUT le document
      reason: string; // la phrase pour l'admin
      findings: { kind: PersonalDataKind; count: number; examples: string[] }[]; // examples = valeurs masquées
    }
  | {
      stage: "classification"; // 2e étape : le LLM, sur le début du document
      reason: string; // notre phrase (décidée par le code)
      kind: string; // la nature du document selon le LLM (« CV », « facture client »…)
      modelReason: string; // la justification du LLM, telle quelle
      supportDocument: boolean;
      aboutPerson: boolean;
      suspiciousInstructions: boolean;
      model: string;
    };

// 5.5d : la LECTURE COMPLÈTE par le LLM, en mode signalement (elle ne refuse jamais).
// flags = les chunks qui parlent d'une personne identifiable, à vérifier par l'admin avant de publier.
export interface DocumentReview {
  status: "done" | "failed"; // failed = la lecture n'a pas pu se faire : l'admin doit le savoir
  flags: { chunkId: string; reason: string }[];
  windows: number; // nombre d'appels au LLM (fenêtres de chunks consécutifs)
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null; // null = prix inconnu pour ce modèle
}

export interface KnowledgeDocumentRecord {
  id: string;
  tenantId: string;
  filename: string;
  contentType: DocumentContentType;
  content: Buffer;
  contentHash: string;
  metadata: DocumentMetadata | null; // 5.3c : PDF seulement (un Markdown a les siennes dans son en-tête)
  status: DocumentStatus;
  error: string | null;
  chunkCount: number | null;
  uploadedBy: string;
  origin: DocumentOrigin;
  publishedBy: string | null;
  publishedAt: Date | null;
  updatedAt: Date;
  indexedAt: Date | null;
  indexReport: IndexRun | null; // 5.4b-2 : null tant que le worker n'est jamais passé
  embeddingTokensTotal: number; // 5.4b-2 : cumul de tous les passages depuis l'import
  embeddingCostUsdTotal: number;
  rejection: DocumentRejection | null; // 5.5c : rempli seulement quand status = 'rejected'
  review: DocumentReview | null; // 5.5d : null = pas (encore) relu en entier (document du dépôt, ou en cours)
}

// Pour une LISTE : tout sauf les octets du fichier et les métadonnées (inutile de lire 31 fichiers pour un tableau).
export type KnowledgeDocumentSummary = Omit<KnowledgeDocumentRecord, "content" | "metadata">;

export interface NewDocument {
  id: string;
  tenantId: string;
  filename: string;
  contentType: DocumentContentType;
  content: Buffer;
  contentHash: string;
  uploadedBy: string;
  origin: DocumentOrigin;
  metadata?: DocumentMetadata | null; // 5.3c : obligatoire pour un PDF (contrainte en base), absent pour un Markdown
}

// 5.2d : les filtres de l'écran d'admin, appliqués PAR LE SERVEUR (pas sur une page déjà chargée).
// 5.2e : les onglets de la maquette (+ « En échec », pour ne jamais perdre un document cassé).
export const DOCUMENT_FILTERS = ["all", "published", "repository", "pending_review", "failed"] as const;
export type DocumentFilter = (typeof DOCUMENT_FILTERS)[number];

export interface DocumentPageQuery {
  limit: number;
  cursor: { key: PageKey; direction: PageDirection } | null; // null = première page
  filter: DocumentFilter;
  search: string | null; // 5.2e : un bout du nom de fichier ou de l'id
}

export interface DocumentPage {
  items: KnowledgeDocumentSummary[];
  nextKey: PageKey | null; // s'il y a une page APRÈS : la position du dernier élément
  prevKey: PageKey | null; // s'il y a une page AVANT : la position du premier élément
  total: number; // documents qui correspondent au filtre + recherche (« sur 27 »)
  offset: number; // combien sont AVANT cette page (« Affichage de 11-20 »)
}

// Les compteurs de l'en-tête (« 27 documents · 1 en cours ») : sur TOUT le tenant, pas sur la page affichée.
export interface DocumentCounts {
  total: number;
  inProgress: number;
  failed: number;
  pendingReview: number;
}

export interface SaveResult {
  // false = le même fichier (même empreinte) était déjà en base : rien à refaire.
  changed: boolean;
  status: DocumentStatus;
}

export interface KnowledgeDocumentRepository {
  save(doc: NewDocument): Promise<SaveResult>;
  findById(id: string): Promise<KnowledgeDocumentRecord | null>;
  // Les trois changements d'état. `contentHash` : on ne touche la ligne QUE si elle contient encore
  // la version qu'on indexe. Si quelqu'un a réimporté entre-temps, notre résultat est périmé : on l'ignore.
  markProcessing(id: string, contentHash: string): Promise<boolean>;
  // 5.4b-2 : `run` = le rapport du passage, enregistré et ajouté aux cumuls.
  markIndexed(id: string, contentHash: string, chunkCount: number, run?: IndexRun): Promise<boolean>;
  markFailed(id: string, contentHash: string, error: string): Promise<boolean>;
  // 5.5c : refusé par le garde-fou. `error` reçoit aussi la phrase (les écrans d'avant l'affichent déjà).
  markRejected(id: string, contentHash: string, rejection: DocumentRejection): Promise<boolean>;
  // 5.5d : la relecture de CETTE version. Gardée jusqu'au prochain fichier différent (save l'efface).
  saveReview(id: string, contentHash: string, review: DocumentReview): Promise<boolean>;
  // 5.1d-2 : l'écran d'admin. 5.2d : paginé (curseur) et filtré.
  listPage(tenantId: string, query: DocumentPageQuery): Promise<DocumentPage>;
  counts(tenantId: string): Promise<DocumentCounts>;
  // Publie CETTE version (contentHash), si elle est indexée, pas encore publiée, et importée par quelqu'un d'autre.
  // Repasse en 'queued' : le worker réindexe avec trust = trusted. false = une condition n'est plus vraie.
  publish(id: string, tenantId: string, publishedBy: string, contentHash: string): Promise<boolean>;
  delete(id: string, tenantId: string): Promise<boolean>;
}

interface DocumentRow {
  id: string;
  tenant_id: string;
  filename: string;
  content_type: DocumentContentType;
  content: Buffer; // pg renvoie un bytea sous forme de Buffer
  content_hash: string;
  metadata: DocumentMetadata | null; // jsonb : pg le renvoie déjà en objet
  status: DocumentStatus;
  error: string | null;
  chunk_count: number | null;
  uploaded_by: string;
  origin: DocumentOrigin;
  published_by: string | null;
  published_at: Date | null;
  updated_at: Date;
  indexed_at: Date | null;
  index_report: IndexRun | null; // jsonb : déjà un objet
  embedding_tokens_total: string; // bigint et numeric arrivent en TEXTE (pg ne les convertit pas, pour ne rien arrondir)
  embedding_cost_usd_total: string;
  rejection: DocumentRejection | null; // jsonb : déjà un objet
  review: DocumentReview | null; // jsonb
}

function toRecord(r: DocumentRow): KnowledgeDocumentRecord {
  return {
    id: r.id, tenantId: r.tenant_id, filename: r.filename, contentType: r.content_type, content: r.content,
    contentHash: r.content_hash, metadata: r.metadata, status: r.status, error: r.error, chunkCount: r.chunk_count,
    uploadedBy: r.uploaded_by, origin: r.origin, publishedBy: r.published_by, publishedAt: r.published_at,
    updatedAt: r.updated_at, indexedAt: r.indexed_at, indexReport: r.index_report,
    embeddingTokensTotal: Number(r.embedding_tokens_total), embeddingCostUsdTotal: Number(r.embedding_cost_usd_total),
    rejection: r.rejection,
    review: r.review,
  };
}

const SUMMARY_COLUMNS = `id, tenant_id, filename, content_type, content_hash, status, error, chunk_count, uploaded_by,
  origin, published_by, published_at, updated_at, indexed_at, index_report, embedding_tokens_total, embedding_cost_usd_total, rejection, review`;

type Queryable = Pick<pg.Pool, "query">;

// Les filtres de la liste, en SQL. Écrits ici, en dur : le client ne choisit qu'une CLÉ de cet objet.
// in_progress ne sert qu'aux compteurs (le polling), pas aux onglets.
const FILTER_SQL: Record<DocumentFilter | "in_progress", string> = {
  all: "TRUE",
  published: "origin = 'upload' AND published_at IS NOT NULL",
  repository: "origin = 'repository'",
  pending_review: "origin = 'upload' AND published_at IS NULL",
  failed: "status IN ('failed', 'rejected')", // 5.5c : un document refusé ne doit pas se perdre non plus
  in_progress: "status IN ('queued', 'processing')",
};

// 5.2e : la recherche est un ILIKE '%…%'. Les caractères spéciaux de LIKE (% _ \) tapés par l'admin
// sont ÉCHAPPÉS : « 100% » cherche vraiment « 100% », pas « 100 suivi de n'importe quoi ».
export function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

type SummaryRow = Omit<DocumentRow, "content" | "metadata"> & { sort_key: string };

function toSummary(r: SummaryRow): KnowledgeDocumentSummary {
  const { content: _content, metadata: _metadata, ...summary } = toRecord({ ...r, content: Buffer.alloc(0), metadata: null });
  return summary;
}

export class PgKnowledgeDocumentRepository implements KnowledgeDocumentRepository {
  constructor(private readonly db: Queryable) {}

  // Nouveau document → inséré en 'queued'.
  // Document connu, fichier DIFFÉRENT → contenu remplacé, retour en 'queued'.
  // Document connu, MÊME fichier → la ligne n'est pas touchée (le WHERE du DO UPDATE l'empêche).
  // Exception : un document en 'failed' repart en 'queued' même sans changement (on veut pouvoir réessayer).
  // 5.1d-2 : un NOUVEAU contenu efface la publication. Ce qu'un 2e admin a relu, c'est l'ANCIENNE version.
  async save(doc: NewDocument): Promise<SaveResult> {
    const { rows } = await this.db.query<{ status: DocumentStatus }>(
      `INSERT INTO knowledge_documents (id, tenant_id, filename, content_type, content, content_hash, status, uploaded_by, origin, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, $8, $9)
       ON CONFLICT (id) DO UPDATE
          SET filename = EXCLUDED.filename, content_type = EXCLUDED.content_type, content = EXCLUDED.content,
              metadata = EXCLUDED.metadata, content_hash = EXCLUDED.content_hash, uploaded_by = EXCLUDED.uploaded_by, origin = EXCLUDED.origin,
              published_by = NULL, published_at = NULL,
              status = 'queued', error = NULL, rejection = NULL, review = NULL, updated_at = now()
        WHERE knowledge_documents.tenant_id = EXCLUDED.tenant_id      -- jamais écraser le document d'un autre tenant
          AND (knowledge_documents.content_hash <> EXCLUDED.content_hash
               OR knowledge_documents.status = 'failed')
       RETURNING status`,
      [doc.id, doc.tenantId, doc.filename, doc.contentType, doc.content, doc.contentHash, doc.uploadedBy, doc.origin,
        doc.metadata ? JSON.stringify(doc.metadata) : null],
    );
    if (rows[0]) return { changed: true, status: rows[0].status };

    // Aucune ligne écrite : soit c'est le même fichier, soit l'id appartient à un autre tenant.
    const existing = await this.findById(doc.id);
    if (!existing || existing.tenantId !== doc.tenantId) {
      throw new Error(`Le document ${doc.id} appartient à un autre tenant`);
    }
    return { changed: false, status: existing.status };
  }

  async findById(id: string): Promise<KnowledgeDocumentRecord | null> {
    const { rows } = await this.db.query<DocumentRow>("SELECT * FROM knowledge_documents WHERE id = $1", [id]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async markProcessing(id: string, contentHash: string): Promise<boolean> {
    return this.transition(id, contentHash, "status = 'processing', error = NULL, rejection = NULL");
  }

  async markIndexed(id: string, contentHash: string, chunkCount: number, run?: IndexRun): Promise<boolean> {
    return this.transition(
      id,
      contentHash,
      `status = 'indexed', error = NULL, chunk_count = $3, indexed_at = now(),
       index_report = $4::jsonb,
       embedding_tokens_total = embedding_tokens_total + $5,
       embedding_cost_usd_total = embedding_cost_usd_total + $6`,
      [chunkCount, run ? JSON.stringify(run) : null, run?.tokens ?? 0, run?.costUsd ?? 0],
    );
  }

  async markFailed(id: string, contentHash: string, error: string): Promise<boolean> {
    return this.transition(id, contentHash, "status = 'failed', error = $3", [error]);
  }

  // 5.5c : chunk_count = 0 : le service a déjà retiré les chunks d'une éventuelle version précédente.
  async markRejected(id: string, contentHash: string, rejection: DocumentRejection): Promise<boolean> {
    return this.transition(id, contentHash, "status = 'rejected', error = $3, rejection = $4::jsonb, chunk_count = 0", [
      rejection.reason,
      JSON.stringify(rejection),
    ]);
  }

  // Pas de changement de statut ni de updated_at : la relecture accompagne l'indexation, elle ne la remplace pas.
  async saveReview(id: string, contentHash: string, review: DocumentReview): Promise<boolean> {
    const { rowCount } = await this.db.query(
      "UPDATE knowledge_documents SET review = $3::jsonb WHERE id = $1 AND content_hash = $2",
      [id, contentHash, JSON.stringify(review)],
    );
    return rowCount === 1;
  }

  // 5.2d : une page de documents, du plus récent au plus ancien. 5.2e : dans les deux sens + recherche.
  // Le filtre vient d'une LISTE FERMÉE (FILTER_SQL) : aucune valeur du client n'est collée dans le SQL.
  async listPage(tenantId: string, query: DocumentPageQuery): Promise<DocumentPage> {
    const where = `tenant_id = $1 AND ${FILTER_SQL[query.filter]} AND ($2::text IS NULL OR filename ILIKE $2 OR id ILIKE $2)`;
    const pattern = query.search ? likePattern(query.search) : null;
    const backward = query.cursor?.direction === "before";

    // Page suivante : les plus ANCIENS que le curseur, du plus récent au plus ancien.
    // Page précédente : les plus RÉCENTS que le curseur, lus dans l'ordre inverse (les plus proches d'abord),
    // puis remis à l'endroit. Dans les deux cas, on demande UNE ligne de plus pour savoir s'il en reste.
    const { rows } = await this.db.query<SummaryRow>(
      `SELECT ${SUMMARY_COLUMNS}, updated_at::text AS sort_key
         FROM knowledge_documents
        WHERE ${where}
          AND ($3::timestamptz IS NULL OR (updated_at, id) ${backward ? ">" : "<"} ($3::timestamptz, $4::text))
        ORDER BY updated_at ${backward ? "ASC" : "DESC"}, id ${backward ? "ASC" : "DESC"}
        LIMIT $5`,
      [tenantId, pattern, query.cursor?.key.sortKey ?? null, query.cursor?.key.id ?? null, query.limit + 1],
    );
    const hasMore = rows.length > query.limit;
    // En reculant, on est arrivé au DÉBUT de la liste : on renvoie la vraie page 1, pleine.
    // Sans ça, si une ligne de la page 1 a disparu (traitée, supprimée), « Précédent » afficherait « 1–9 ».
    if (backward && !hasMore) return this.listPage(tenantId, { ...query, cursor: null });
    const pageRows = rows.slice(0, query.limit);
    if (backward) pageRows.reverse();

    // Piège : la clé de tri est la date en TEXTE (updated_at::text), pas un Date JavaScript.
    // Postgres stocke des microsecondes, un Date n'a que des millisecondes : arrondie, la date ferait sauter
    // (ou répéter) les documents mis à jour dans la même milliseconde.
    const keyOf = (r: SummaryRow | undefined): PageKey | null => (r ? { sortKey: r.sort_key, id: r.id } : null);
    const first = pageRows[0];
    const last = pageRows.at(-1);

    // Le total ET la position de la page en UNE requête : « Affichage de 11-20 sur 27 ».
    const { rows: countRows } = await this.db.query<{ total: number; offset: number }>(
      `SELECT count(*)::int AS "total",
              count(*) FILTER (WHERE (updated_at, id) > ($3::timestamptz, $4::text))::int AS "offset"
         FROM knowledge_documents
        WHERE ${where}`,
      [tenantId, pattern, first?.sort_key ?? null, first?.id ?? null],
    );

    return {
      items: pageRows.map(toSummary),
      // En arrière, il y a forcément une page après (on en vient). En avant, il y a une page avant si on avait un curseur.
      nextKey: backward ? keyOf(last) : hasMore ? keyOf(last) : null,
      prevKey: backward ? (hasMore ? keyOf(first) : null) : query.cursor ? keyOf(first) : null,
      total: countRows[0]?.total ?? 0,
      offset: countRows[0]?.offset ?? 0,
    };
  }

  async counts(tenantId: string): Promise<DocumentCounts> {
    // Un seul passage sur la table : FILTER compte plusieurs choses à la fois.
    const { rows } = await this.db.query<DocumentCounts>(
      `SELECT count(*)::int AS "total",
              count(*) FILTER (WHERE ${FILTER_SQL.in_progress})::int AS "inProgress",
              count(*) FILTER (WHERE ${FILTER_SQL.failed})::int AS "failed",
              count(*) FILTER (WHERE ${FILTER_SQL.pending_review})::int AS "pendingReview"
         FROM knowledge_documents
        WHERE tenant_id = $1`,
      [tenantId],
    );
    return rows[0] ?? { total: 0, inProgress: 0, failed: 0, pendingReview: 0 };
  }

  // 5.7f : les documents à réindexer en masse (script kb:reindex), tous tenants ou un seul.
  // Pas dans l'interface : c'est un outil d'exploitation, pas un besoin de l'application.
  // - reindexable : indexés ET déjà validés (dépôt Git, ou import publié) : ils ne repassent pas par le garde-fou.
  // - awaitingReview : importés par le web, pas encore publiés. On les laisse : le garde-fou n'a pas à repayer,
  //   et ils seront réindexés (avec leurs contextes) à la publication.
  async listForReindex(tenantId?: string): Promise<{ reindexable: string[]; awaitingReview: string[] }> {
    const { rows } = await this.db.query<{ id: string; reviewed: boolean }>(
      `SELECT id, (origin = 'repository' OR published_at IS NOT NULL) AS reviewed
         FROM knowledge_documents
        WHERE status = 'indexed' AND ($1::text IS NULL OR tenant_id = $1)
        ORDER BY id`,
      [tenantId ?? null],
    );
    return {
      reindexable: rows.filter((r) => r.reviewed).map((r) => r.id),
      awaitingReview: rows.filter((r) => !r.reviewed).map((r) => r.id),
    };
  }

  // TOUTES les conditions dans le WHERE : vérifier puis écrire en deux requêtes laisserait une fenêtre
  // (un réimport entre les deux). Ici, c'est atomique : soit tout est vrai et on publie, soit rien ne change.
  async publish(id: string, tenantId: string, publishedBy: string, contentHash: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE knowledge_documents
          SET published_by = $3, published_at = now(), status = 'queued', updated_at = now()
        WHERE id = $1 AND tenant_id = $2
          AND origin = 'upload' AND published_at IS NULL
          AND status = 'indexed' AND content_hash = $4
          AND uploaded_by <> $3`,
      [id, tenantId, publishedBy, contentHash],
    );
    return rowCount === 1;
  }

  // Ses chunks partent avec lui (ON DELETE CASCADE) : il disparaît des réponses au même instant.
  async delete(id: string, tenantId: string): Promise<boolean> {
    const { rowCount } = await this.db.query("DELETE FROM knowledge_documents WHERE id = $1 AND tenant_id = $2", [id, tenantId]);
    return rowCount === 1;
  }

  // UPDATE … WHERE content_hash = $2 : atomique. true = on a bien changé l'état de CETTE version.
  private async transition(id: string, contentHash: string, set: string, extra: unknown[] = []): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE knowledge_documents SET ${set}, updated_at = now() WHERE id = $1 AND content_hash = $2`,
      [id, contentHash, ...extra],
    );
    return rowCount === 1;
  }
}