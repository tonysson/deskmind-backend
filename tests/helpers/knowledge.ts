import type {
  ChunkLabels,
  DocumentChunksPage,
  IndexedFingerprint,
  KnowledgeChunkRepository,
  ScoredChunk,
  StoredChunk,
} from "../../src/repositories/knowledge-chunk-repository.js";
import type { IndexingQueue } from "../../src/jobs/indexing-queue.js";
import type {
  DocumentCounts,
  DocumentFilter,
  DocumentPage,
  DocumentPageQuery,
  DocumentRejection,
  DocumentReview,
  IndexRun,
  KnowledgeDocumentRecord,
  KnowledgeDocumentRepository,
  KnowledgeDocumentSummary,
  NewDocument,
  SaveResult,
} from "../../src/repositories/knowledge-document-repository.js";

// Un faux repository en mémoire : on teste la LOGIQUE d'indexation, sans PostgreSQL.
export class InMemoryChunkRepository implements KnowledgeChunkRepository {
  readonly rows = new Map<string, StoredChunk>();

  async fingerprints(documentId: string): Promise<Map<string, IndexedFingerprint>> {
    return new Map(
      [...this.rows]
        .filter(([, r]) => r.chunk.documentId === documentId)
        .map(([id, r]) => [
          id,
          {
            contentHash: r.contentHash, embeddingModel: r.embeddingModel, embeddingHash: r.embeddingHash ?? null,
            context: r.chunk.context ?? null, contextHash: r.chunk.contextHash ?? null, // 5.7e
          },
        ]),
    );
  }
  async upsert(rows: StoredChunk[]): Promise<void> {
    for (const row of rows) this.rows.set(row.chunk.id, row);
  }
  // 5.4b-3 : l'étiquette change, le vecteur (et son empreinte) reste. On COMPTE les appels, pour les tests.
  relabelCalls = 0;
  async updateLabels(rows: ChunkLabels[]): Promise<void> {
    this.relabelCalls += rows.length;
    for (const { chunk, contentHash } of rows) {
      const before = this.rows.get(chunk.id);
      if (before) this.rows.set(chunk.id, { ...before, chunk: { ...before.chunk, audience: chunk.audience, trust: chunk.trust }, contentHash });
    }
  }
  async deleteDocumentChunksExcept(documentId: string, keepIds: string[]): Promise<number> {
    const toDelete = [...this.rows]
      .filter(([id, r]) => r.chunk.documentId === documentId && !keepIds.includes(id))
      .map(([id]) => id);
    for (const id of toDelete) this.rows.delete(id);
    return toDelete.length;
  }
  async searchHybrid(): Promise<ScoredChunk[]> {
    return [];
  }
  async listByDocument(documentId: string, tenantId: string, afterPosition: number, limit: number): Promise<DocumentChunksPage> {
    const all = [...this.rows.values()]
      .filter((r) => r.chunk.documentId === documentId && r.chunk.tenantId === tenantId)
      .map((r) => ({ chunk: r.chunk, position: Number(r.chunk.id.split("#").pop()) }))
      .sort((a, b) => a.position - b.position);
    return { chunks: all.filter((c) => c.position > afterPosition).slice(0, limit + 1), total: all.length };
  }
  async searchByText(): Promise<ScoredChunk[]> {
    return [];
  }
  async searchByVector(): Promise<ScoredChunk[]> {
    return [];
  }
}

// 5.1b : la même logique que PgKnowledgeDocumentRepository, en mémoire, pour tester le service sans PostgreSQL.
export class InMemoryDocumentRepository implements KnowledgeDocumentRepository {
  readonly rows = new Map<string, KnowledgeDocumentRecord>();

  async save(doc: NewDocument): Promise<SaveResult> {
    const before = this.rows.get(doc.id);
    if (before && before.tenantId !== doc.tenantId) throw new Error(`Le document ${doc.id} appartient à un autre tenant`);
    if (before && before.contentHash === doc.contentHash && before.status !== "failed") {
      return { changed: false, status: before.status };
    }
    this.rows.set(doc.id, {
      ...doc, metadata: doc.metadata ?? null, status: "queued", error: null, rejection: null, review: null, chunkCount: before?.chunkCount ?? null,
      publishedBy: null, publishedAt: null, // un nouveau contenu efface la publication
      updatedAt: new Date(), indexedAt: before?.indexedAt ?? null,
      indexReport: before?.indexReport ?? null,
      embeddingTokensTotal: before?.embeddingTokensTotal ?? 0, embeddingCostUsdTotal: before?.embeddingCostUsdTotal ?? 0,
    });
    return { changed: true, status: "queued" };
  }
  async findById(id: string): Promise<KnowledgeDocumentRecord | null> {
    return this.rows.get(id) ?? null;
  }
  async markProcessing(id: string, contentHash: string): Promise<boolean> {
    return this.update(id, contentHash, { status: "processing", error: null, rejection: null });
  }
  async markIndexed(id: string, contentHash: string, chunkCount: number, run?: IndexRun): Promise<boolean> {
    const row = this.rows.get(id);
    return this.update(id, contentHash, {
      status: "indexed", error: null, chunkCount, indexedAt: new Date(), indexReport: run ?? null,
      embeddingTokensTotal: (row?.embeddingTokensTotal ?? 0) + (run?.tokens ?? 0),
      embeddingCostUsdTotal: (row?.embeddingCostUsdTotal ?? 0) + (run?.costUsd ?? 0),
    });
  }
  async markFailed(id: string, contentHash: string, error: string): Promise<boolean> {
    return this.update(id, contentHash, { status: "failed", error });
  }
  // 5.5c : comme le SQL : la phrase dans error, le détail dans rejection, 0 chunk.
  async markRejected(id: string, contentHash: string, rejection: DocumentRejection): Promise<boolean> {
    return this.update(id, contentHash, { status: "rejected", error: rejection.reason, rejection, chunkCount: 0 });
  }
  // 5.5d : comme le SQL : ni statut ni date changés.
  async saveReview(id: string, contentHash: string, review: DocumentReview): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.contentHash !== contentHash) return false;
    this.rows.set(id, { ...row, review });
    return true;
  }
  // Même tri, mêmes filtres et même règle de curseur que le SQL. Ici, la clé de tri est la date ISO.
  async listPage(tenantId: string, query: DocumentPageQuery): Promise<DocumentPage> {
    const needle = query.search?.toLowerCase();
    const matching = [...this.rows.values()]
      .filter((d) => d.tenantId === tenantId && matches(d, query.filter))
      .filter((d) => !needle || d.filename.toLowerCase().includes(needle) || d.id.toLowerCase().includes(needle))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? 1 : -1)); // du plus récent au plus ancien
    const keyOf = (d: KnowledgeDocumentRecord | undefined) => (d ? { sortKey: d.updatedAt.toISOString(), id: d.id } : null);
    const cursor = query.cursor;
    let pageRows: KnowledgeDocumentRecord[];
    let hasMore: boolean;
    if (cursor?.direction === "before") {
      const newer = matching.filter((d) => isAfter(cursor.key.sortKey, cursor.key.id, d)); // plus récents que le curseur
      pageRows = newer.slice(-query.limit);
      hasMore = newer.length > query.limit;
      if (!hasMore) return this.listPage(tenantId, { ...query, cursor: null }); // arrivé au début : la vraie page 1
    } else {
      const older = cursor ? matching.filter((d) => isAfter(d.updatedAt.toISOString(), d.id, { updatedAt: new Date(cursor.key.sortKey), id: cursor.key.id })) : matching;
      pageRows = older.slice(0, query.limit);
      hasMore = older.length > query.limit;
    }
    const first = pageRows[0];
    const backward = cursor?.direction === "before";
    return {
      items: pageRows.map(({ content: _content, metadata: _metadata, ...summary }): KnowledgeDocumentSummary => summary),
      nextKey: backward || hasMore ? keyOf(pageRows.at(-1)) : null,
      prevKey: backward ? (hasMore ? keyOf(first) : null) : cursor ? keyOf(first) : null,
      total: matching.length,
      offset: first ? matching.indexOf(first) : 0,
    };
  }
  async counts(tenantId: string): Promise<DocumentCounts> {
    const rows = [...this.rows.values()].filter((d) => d.tenantId === tenantId);
    return {
      total: rows.length,
      inProgress: rows.filter((d) => matches(d, "in_progress")).length,
      failed: rows.filter((d) => matches(d, "failed")).length,
      pendingReview: rows.filter((d) => matches(d, "pending_review")).length,
    };
  }
  async publish(id: string, tenantId: string, publishedBy: string, contentHash: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (
      !row || row.tenantId !== tenantId || row.origin !== "upload" || row.publishedAt !== null ||
      row.status !== "indexed" || row.contentHash !== contentHash || row.uploadedBy === publishedBy
    ) return false;
    this.rows.set(id, { ...row, publishedBy, publishedAt: new Date(), status: "queued" });
    return true;
  }
  async delete(id: string, tenantId: string): Promise<boolean> {
    if (this.rows.get(id)?.tenantId !== tenantId) return false;
    return this.rows.delete(id);
  }
  private update(id: string, contentHash: string, patch: Partial<KnowledgeDocumentRecord>): boolean {
    const row = this.rows.get(id);
    if (!row || row.contentHash !== contentHash) return false;
    this.rows.set(id, { ...row, ...patch, updatedAt: new Date() });
    return true;
  }
}

function matches(d: KnowledgeDocumentRecord, filter: DocumentFilter | "in_progress"): boolean {
  if (filter === "in_progress") return d.status === "queued" || d.status === "processing";
  if (filter === "failed") return d.status === "failed" || d.status === "rejected"; // 5.5c : comme le SQL
  if (filter === "pending_review") return d.origin === "upload" && d.publishedAt === null;
  if (filter === "published") return d.origin === "upload" && d.publishedAt !== null;
  if (filter === "repository") return d.origin === "repository";
  return true;
}

// (sortKey, id) < (other.updatedAt, other.id) : la position (sortKey, id) est PLUS ANCIENNE que other.
function isAfter(sortKey: string, id: string, other: { updatedAt: Date; id: string }): boolean {
  const t = Date.parse(sortKey);
  const o = other.updatedAt.getTime();
  return t < o || (t === o && id < other.id);
}

// 5.1d-2 : une file qui note ce qu'on lui confie, sans pg-boss.
export class RecordingQueue implements IndexingQueue {
  readonly enqueued: string[] = [];
  async enqueue(documentId: string): Promise<void> {
    this.enqueued.push(documentId);
  }
}