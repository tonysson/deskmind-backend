import { createHash } from "node:crypto";
import type { AuthContext } from "../auth/auth-context.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import type { IndexingQueue } from "../jobs/indexing-queue.js";
import { inspectPdf, PdfExtractionError } from "../knowledge/extract-pdf.js";
import { parseDocumentMetadata, parseKnowledgeDocument } from "../knowledge/parse-document.js";
import type { Logger } from "../observability/logger.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import { canManageKnowledge, canPublish } from "../policies/knowledge-admin.js";
import type {
  DocumentCounts,
  DocumentFilter,
  KnowledgeDocumentRepository,
  KnowledgeDocumentSummary,
} from "../repositories/knowledge-document-repository.js";
import type { UserDirectory } from "../repositories/user-repository.js";
import type { Audience, DocumentMetadata, Trust } from "../types/knowledge.js";
import { decodeCursor, encodeCursor, type Page, type PageDirection } from "../types/page.js";

// Un fichier reçu par la route, déjà sorti du HTTP (le service ne connaît pas multer).
export interface UploadedFile {
  originalName: string;
  bytes: Buffer;
}

// 5.3c-2 : ce que l'admin choisit dans le formulaire. L'audience ne sert qu'aux PDF (un Markdown a la sienne
// dans son en-tête). Défaut prudent : « internal » (une erreur rend le document moins utile, sans le faire fuiter).
export interface SubmitOptions {
  audience: Audience;
}

const sha256 = (...parts: (Buffer | string)[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
};

// « Grille Tarifaire 2026 (v2).pdf » → « grille-tarifaire-2026-v2 » : un id stable, lisible, sans accents.
export function slugOf(filename: string): string {
  return filename
    .replace(/\.pdf$/i, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // retire les accents (é → e)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

// Où en est la fiabilité d'un document, pour l'écran d'admin.
export type Publication = "repository" | "pending_review" | "published";

// Ce que l'API renvoie : jamais les octets du fichier.
export interface DocumentView extends Omit<KnowledgeDocumentSummary, "contentHash"> {
  publication: Publication;
  canPublish: boolean; // l'utilisateur COURANT peut-il publier ? (le front affiche le bouton seulement si oui)
  // Pour l'affichage. null = la personne n'a plus accès, ou il n'y en a pas (dépôt Git, pas encore publié).
  uploadedByEmail: string | null;
  publishedByEmail: string | null;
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

// 5.4a : un chunk vu par l'explorateur de l'admin. Exactement le texte que le modèle lira (une fois publié).
export interface ChunkView {
  id: string;
  position: number; // 0, 1, 2… : sa place dans le document
  section: string; // le chemin des titres : « Grille tarifaire Factura 2026 > 2. Options »
  text: string;
  audience: Audience;
  trust: Trust;
  context: string | null; // 5.7e-2 : l'étiquette écrite par le LLM pour la RECHERCHE (null = pas encore de contexte)
}

export interface ChunkListPage {
  items: ChunkView[];
  nextCursor: string | null; // null = dernier chunk atteint
  total: number;
}

// Le curseur des chunks : la place du dernier chunk reçu, en base64url (opaque pour le client, comme en 5.2d).
const encodeChunkCursor = (position: number) => Buffer.from(String(position), "utf8").toString("base64url");
function decodeChunkCursor(cursor: string): number | null {
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  return /^\d{1,6}$/.test(text) ? Number(text) : null;
}

export interface SubmitResult {
  document: DocumentView;
  queued: boolean; // false = le même fichier était déjà là : rien à refaire
}

function publicationOf(doc: Pick<KnowledgeDocumentSummary, "origin" | "publishedAt">): Publication {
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
    private readonly chunks: KnowledgeChunkRepository, // 5.4a : pour l'explorateur de chunks
    private readonly users: UserDirectory,
  ) {}

  async submit(auth: AuthContext, file: UploadedFile, options: SubmitOptions = { audience: "internal" }): Promise<SubmitResult> {
    this.requireAdmin(auth);
    const name = file.originalName.toLowerCase();
    const prepared = name.endsWith(".pdf")
      ? await this.preparePdf(auth, file, options)
      : name.endsWith(".md")
        ? this.prepareMarkdown(auth, file)
        : null;
    if (!prepared) throw new ValidationError("Seuls les fichiers Markdown (.md) et PDF (.pdf) sont acceptés");

    // 5.3d : un document du dépôt Git est géré dans Git. Sans ce garde-fou, un import web du même id
    // l'écrasait : il redevenait « À relire » (non fiable) et changeait d'audience, sans prévenir personne.
    const existing = await this.documents.findById(prepared.id);
    if (existing?.origin === "repository") {
      throw new ConflictError(`« ${prepared.id} » est géré dans le dépôt Git : modifie-le là-bas, puis lance kb:import`);
    }

    const saved = await this.documents.save({
      ...prepared, filename: file.originalName, content: file.bytes, uploadedBy: auth.userId, origin: "upload",
    });
    if (saved.changed) await this.queue.enqueue(prepared.id);

    this.logger.info(
      { event: "kb.document.submitted", documentId: prepared.id, contentType: prepared.contentType, changed: saved.changed, bytes: file.bytes.length },
      "document importé",
    );
    return { document: await this.get(auth, prepared.id), queued: saved.changed };
  }

  // Un Markdown : on lit l'en-tête tout de suite. Sans en-tête valide → 400 maintenant, pas 2 minutes plus tard.
  private prepareMarkdown(auth: AuthContext, file: UploadedFile) {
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
    return { id, tenantId, contentType: "text/markdown" as const, metadata: null, contentHash: sha256(file.bytes) };
  }

  // 5.3c-2 : un PDF n'a pas d'en-tête. Le SERVEUR construit l'étiquette : le tenant vient du jeton, l'id du nom
  // du fichier, le titre du PDF (sinon du nom), l'audience du formulaire. Les mêmes règles zod que l'en-tête
  // d'un Markdown la vérifient. Le texte, lui, sera extrait par le worker (scan détecté à ce moment-là).
  private async preparePdf(auth: AuthContext, file: UploadedFile, options: SubmitOptions) {
    // Le nom du fichier ne prouve rien : un vrai PDF commence par « %PDF- » (son « nombre magique »).
    if (!file.bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      throw new ValidationError(`${file.originalName} n'est pas un vrai fichier PDF`);
    }
    let inspected: { title: string | null };
    try {
      inspected = await inspectPdf(new Uint8Array(file.bytes));
    } catch (error) {
      if (error instanceof PdfExtractionError) throw new ValidationError(`${file.originalName} : ${error.message}`);
      throw error;
    }
    const slug = slugOf(file.originalName);
    if (!slug) throw new ValidationError("Nom de fichier inutilisable : renomme le PDF avec des lettres ou des chiffres");

    const metadata: DocumentMetadata = parseDocumentMetadata(
      {
        id: `${auth.tenantId}/pdf/${slug}`,
        tenant: auth.tenantId,
        title: inspected.title ?? file.originalName.replace(/\.pdf$/i, ""),
        product: "general", // inconnus pour un import web : des valeurs neutres (non utilisées par la recherche)
        version: "upload",
        audience: options.audience,
        lang: "fr",
        updated_at: new Date().toISOString().slice(0, 10),
      },
      file.originalName,
    );
    // L'empreinte : le PDF + ce qui change le résultat (pas la date du jour, sinon le même fichier réimporté
    // demain serait réindexé pour rien).
    const { updated_at: _date, ...stable } = metadata;
    return {
      id: metadata.id, tenantId: auth.tenantId, contentType: "application/pdf" as const, metadata,
      contentHash: sha256(file.bytes, JSON.stringify(stable)),
    };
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
      items: await this.toViews(auth, page.items),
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
    const [view] = await this.toViews(auth, [summary]);
    return view!;
  }

  // 5.4a : ce que le modèle lira, chunk par chunk. Réservé aux admins : on y voit aussi les imports pas encore relus.
  async listChunks(auth: AuthContext, id: string, query: { limit: number; after?: string }): Promise<ChunkListPage> {
    await this.get(auth, id); // admin ? document de SON tenant ? Sinon 403 / 404, avec les mêmes règles que la fiche
    const afterPosition = query.after === undefined ? -1 : decodeChunkCursor(query.after);
    if (afterPosition === null) throw new ValidationError("curseur invalide");

    const page = await this.chunks.listByDocument(id, auth.tenantId, afterPosition, query.limit);
    const items = page.chunks.slice(0, query.limit).map(({ chunk, position }): ChunkView => ({
      id: chunk.id, position, section: chunk.section, text: chunk.text, audience: chunk.audience, trust: chunk.trust,
      context: chunk.context ?? null,
    }));
    const last = items.at(-1);
    return {
      items,
      nextCursor: page.chunks.length > query.limit && last ? encodeChunkCursor(last.position) : null,
      total: page.total,
    };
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

  // Toute la page d'un coup : UNE requête pour les e-mails, pas une par document.
  private async toViews(auth: AuthContext, docs: KnowledgeDocumentSummary[]): Promise<DocumentView[]> {
    const ids = new Set(docs.flatMap((doc) => (doc.publishedBy ? [doc.uploadedBy, doc.publishedBy] : [doc.uploadedBy])));
    const emails = await this.users.emailsOf(auth.tenantId, [...ids]);
    return docs.map(({ contentHash: _hash, ...doc }) => {
      const publication = publicationOf(doc);
      return {
        ...doc,
        publication,
        canPublish: publication === "pending_review" && doc.status === "indexed" && canPublish(auth, doc).allowed,
        uploadedByEmail: emails.get(doc.uploadedBy) ?? null,
        publishedByEmail: doc.publishedBy ? (emails.get(doc.publishedBy) ?? null) : null,
      };
    });
  }
}