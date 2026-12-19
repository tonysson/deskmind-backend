import { createHash } from "node:crypto";
import type { AuthContext } from "../auth/auth-context.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import type { IndexingQueue } from "../jobs/indexing-queue.js";
import { parseKnowledgeDocument } from "../knowledge/parse-document.js";
import type { Logger } from "../observability/logger.js";
import { canManageKnowledge, canPublish } from "../policies/knowledge-admin.js";
import type {
  DocumentCounts,
  DocumentFilter,
  KnowledgeDocumentRepository,
  KnowledgeDocumentSummary,
} from "../repositories/knowledge-document-repository.js";
import { decodeCursor, encodeCursor, type Page, type PageDirection } from "../types/page.js";

// Un fichier reçu par la route, déjà sorti du HTTP (le service ne connaît pas multer).
export interface UploadedFile {
  originalName: string;
  bytes: Buffer;
}

// Où en est la fiabilité d'un document, pour l'écran d'admin.
export type Publication = "repository" | "pending_review" | "published";

// Ce que l'API renvoie : jamais les octets du fichier.
export interface DocumentView extends Omit<KnowledgeDocumentSummary, "contentHash"> {
  publication: Publication;
  canPublish: boolean; // l'utilisateur COURANT peut-il publier ? (le front affiche le bouton seulement si oui)
}

// 5.2d : une page de la liste + les compteurs du tenant (affichés en tête de l'écran).
// 5.2e : + total et position, pour « Affichage de 11-20 sur 27 ».
export interface DocumentListPage extends Page<DocumentView> {
  total: number;
  offset: number;
  counts: DocumentCounts;
}

export interface ListDocumentsQuery {
  limit: number;
  cursor?: { value: string; direction: PageDirection };
  filter: DocumentFilter;
  search?: string;
}

export interface SubmitResult {
  document: DocumentView;
  queued: boolean; // false = le même fichier était déjà là : rien à refaire
}

function publicationOf(doc: KnowledgeDocumentSummary): Publication {
  if (doc.origin === "repository") return "repository";
  return doc.publishedAt ? "published" : "pending_review";
}

// 5.1d-2 : l'import par le web. Les vérifications RAPIDES (droits, format, en-tête, tenant) sont faites ICI,
// pendant la requête : l'admin a la réponse tout de suite. Le travail LENT (découpe, embeddings) part en file.
export class KnowledgeDocumentService {
  constructor(
    private readonly documents: KnowledgeDocumentRepository,
    private readonly queue: IndexingQueue,
    private readonly logger: Logger,
  ) {}

  async submit(auth: AuthContext, file: UploadedFile): Promise<SubmitResult> {
    this.requireAdmin(auth);
    if (!file.originalName.toLowerCase().endsWith(".md")) {
      throw new ValidationError("Seuls les fichiers Markdown (.md) sont acceptés pour l'instant");
    }

    // On lit l'en-tête tout de suite : un fichier sans en-tête valide est refusé en 400, pas 2 minutes plus tard.
    let id: string;
    let tenantId: string;
    try {
      ({ id, tenantId } = parseKnowledgeDocument(file.bytes.toString("utf8").replace(/^\uFEFF/, ""), file.originalName));
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : String(error));
    }
    // Le tenant vient du JETON, jamais du fichier : on vérifie que le fichier dit la même chose.
    if (tenantId !== auth.tenantId || !id.startsWith(`${auth.tenantId}/`)) {
      throw new ValidationError(`Ce document appartient au tenant « ${tenantId} » : tu ne peux importer que pour le tien`);
    }

    const saved = await this.documents.save({
      id, tenantId, filename: file.originalName, contentType: "text/markdown", content: file.bytes,
      contentHash: createHash("sha256").update(file.bytes).digest("hex"), uploadedBy: auth.userId, origin: "upload",
    });
    if (saved.changed) await this.queue.enqueue(id);

    this.logger.info({ event: "kb.document.submitted", documentId: id, changed: saved.changed, bytes: file.bytes.length }, "document importé");
    return { document: await this.get(auth, id), queued: saved.changed };
  }

  async list(auth: AuthContext, query: ListDocumentsQuery): Promise<DocumentListPage> {
    this.requireAdmin(auth);
    const key = query.cursor ? decodeCursor(query.cursor.value) : null;
    if (query.cursor && !key) throw new ValidationError("curseur de pagination invalide");
    const cursor = query.cursor && key ? { key, direction: query.cursor.direction } : null;

    // Les deux lectures sont indépendantes : on les lance en même temps.
    const [page, counts] = await Promise.all([
      this.documents.listPage(auth.tenantId, { limit: query.limit, cursor, filter: query.filter, search: query.search || null }),
      this.documents.counts(auth.tenantId),
    ]);
    return {
      items: page.items.map((doc) => this.toView(auth, doc)),
      nextCursor: page.nextKey ? encodeCursor(page.nextKey) : null,
      prevCursor: page.prevKey ? encodeCursor(page.prevKey) : null,
      total: page.total,
      offset: page.offset,
      counts,
    };
  }

  async get(auth: AuthContext, id: string): Promise<DocumentView> {
    this.requireAdmin(auth);
    const doc = await this.documents.findById(id);
    // Autre tenant ou inexistant : la même réponse (on ne révèle pas qu'un id existe ailleurs).
    if (!doc || doc.tenantId !== auth.tenantId) throw new NotFoundError("Document introuvable");
    const { content: _content, ...summary } = doc;
    return this.toView(auth, summary);
  }

  // Les 4 yeux : un AUTRE admin rend le document fiable. Puis le worker le réindexe avec trust = trusted.
  async publish(auth: AuthContext, id: string): Promise<DocumentView> {
    const doc = await this.documents.findById(id);
    if (!doc || doc.tenantId !== auth.tenantId) throw new NotFoundError("Document introuvable");

    const decision = canPublish(auth, doc);
    if (!decision.allowed) {
      throw new ForbiddenError(
        decision.reason === "self_publication"
          ? "Tu as importé ce document : un autre admin doit le publier (principe des 4 yeux)"
          : "Seul un admin peut publier un document",
      );
    }
    if (doc.origin === "repository") throw new ConflictError("Ce document vient du dépôt Git : il est déjà fiable");
    if (doc.publishedAt) throw new ConflictError("Ce document est déjà publié");
    if (doc.status !== "indexed") throw new ConflictError("Le document doit être indexé avant d'être publié");

    // L'écriture refait TOUTES les vérifications dans la même requête SQL : si le fichier a été réimporté
    // pendant qu'on lisait, la publication échoue (on ne publie jamais une version qu'on n'a pas relue).
    if (!(await this.documents.publish(id, auth.tenantId, auth.userId, doc.contentHash))) {
      throw new ConflictError("Le document a changé entre-temps : recharge la page");
    }
    await this.queue.enqueue(id);
    // Journal d'audit : qui a rendu quel contenu fiable, et lequel (l'empreinte identifie la version exacte).
    this.logger.info(
      { event: "kb.document.published", documentId: id, uploadedBy: doc.uploadedBy, contentHash: doc.contentHash },
      "document publié",
    );
    return this.get(auth, id);
  }

  async remove(auth: AuthContext, id: string): Promise<void> {
    this.requireAdmin(auth);
    if (!(await this.documents.delete(id, auth.tenantId))) throw new NotFoundError("Document introuvable");
    this.logger.info({ event: "kb.document.deleted", documentId: id }, "document supprimé");
  }

  private requireAdmin(auth: AuthContext): void {
    if (!canManageKnowledge(auth)) throw new ForbiddenError("Réservé aux admins de la base de connaissances");
  }

  private toView(auth: AuthContext, doc: KnowledgeDocumentSummary): DocumentView {
    const { contentHash: _hash, ...rest } = doc;
    const publication = publicationOf(doc);
    return {
      ...rest,
      publication,
      canPublish: publication === "pending_review" && doc.status === "indexed" && canPublish(auth, doc).allowed,
    };
  }
}