import { EmbeddingError } from "../embeddings/embedding-error.js";
import type { MeteredEmbeddingProvider } from "../embeddings/embedding-provider.js";
import { indexDocumentChunks, type IndexReport } from "../knowledge/index-document-chunks.js";
import { chunkDocument } from "../knowledge/chunk-document.js";
import type { ChunkContextualizer } from "../knowledge/chunk-contextualizer.js";
import { contextualizeChunks, type ContextReport } from "../knowledge/contextualize-chunks.js";
import { extractPdf, PdfExtractionError } from "../knowledge/extract-pdf.js";
import type { DocumentGuard } from "../knowledge/import-guard.js";
import { parseDocumentMetadata, parseKnowledgeDocument, toKnowledgeDocument } from "../knowledge/parse-document.js";
import { LlmError } from "../llm/llm-error.js";
import type { Logger } from "../observability/logger.js";
import { currentContext } from "../observability/request-context.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import type {
  DocumentRejection,
  DocumentReview,
  KnowledgeDocumentRecord,
  KnowledgeDocumentRepository,
} from "../repositories/knowledge-document-repository.js";
import type { KnowledgeChunk, KnowledgeDocument } from "../types/knowledge.js";

// Une erreur DÉFINITIVE : le document lui-même est mauvais (en-tête invalide, mauvais tenant…).
// Réessayer ne servirait à rien : le même fichier donnera la même erreur. Le message est montré à l'admin.
export class DocumentRejectedError extends Error {}

// 5.5c : le garde-fou n'a pas pu donner de verdict (pas configuré, ou LLM en erreur définitive).
// On n'indexe PAS pour autant : un contrôle qui n'a pas eu lieu n'est pas un contrôle réussi (« fail closed »).
class ImportCheckUnavailableError extends Error {}

export type IndexDocumentOutcome =
  | { status: "indexed"; chunkCount: number; report: IndexReport; tokens: number; costUsd: number | undefined; context: ContextReport }
  | { status: "failed"; error: string } // rejeté : erreur définitive, enregistrée sur le document
  | { status: "rejected"; rejection: DocumentRejection } // 5.5c : refusé par le garde-fou d'import, rien n'est indexé
  | { status: "skipped"; reason: "missing" | "superseded" }; // supprimé, ou réimporté pendant qu'on travaillait

export interface IndexDocumentOptions {
  // 5.1c : le worker dira si c'est la dernière tentative. Une panne PASSAGÈRE (OpenAI, réseau) n'est
  // enregistrée comme 'failed' qu'à la dernière ; avant, on relance l'erreur pour que la file réessaie.
  isLastAttempt?: boolean;
}

const MAX_CHARS = 1200; // la même taille de chunk que depuis la leçon 2

// 5.1b : LE code qui transforme « un document en base » en « des chunks cherchables ».
// Aujourd'hui appelé par le script kb:import ; en 5.1c, par le worker. Il ne sait pas qui l'appelle.
export class KnowledgeIngestionService {
  constructor(
    private readonly documents: KnowledgeDocumentRepository,
    private readonly chunks: KnowledgeChunkRepository,
    // 5.1d-1 : une FABRIQUE plutôt qu'une instance. Chaque indexation prend son propre fournisseur,
    // donc son propre compteur de tokens : le coût d'UN document, même avec 4 indexations en parallèle.
    private readonly newEmbeddings: () => MeteredEmbeddingProvider,
    private readonly logger: Logger,
    // 5.5c : le garde-fou d'import. null = cet appelant n'indexe QUE des documents du dépôt (kb:import),
    // déjà relus en revue de code. Si un document importé par le web arrive quand même : refus de l'indexer.
    private readonly guard: DocumentGuard | null,
    // 5.7e : le contextual retrieval. null = pas de LLM pour écrire les contextes : on reprend ceux encore valables.
    private readonly contextualizer: Pick<ChunkContextualizer, "contextualize"> | null = null,
  ) {}

  async indexDocument(documentId: string, { isLastAttempt = true }: IndexDocumentOptions = {}): Promise<IndexDocumentOutcome> {
    const record = await this.documents.findById(documentId);
    if (!record) return { status: "skipped", reason: "missing" }; // supprimé entre-temps : rien à faire
    
    // 7.5c : le client, lu sur le document. Même geste que authenticate, qui le lit sur le jeton.
    // Tous les appels au LLM qui suivent (classification, relecture, contextes) iront sur son compte.
    const context = currentContext();
    if (context) context.tenantId = record.tenantId;
    // On travaille sur UNE version précise du fichier (son empreinte). Si la ligne ne la contient plus, on s'arrête.
    if (!(await this.documents.markProcessing(record.id, record.contentHash))) {
      return { status: "skipped", reason: "superseded" };
    }

    const started = performance.now();
    const embeddings = this.newEmbeddings();
    const usageBefore = embeddings.usage; // une instance partagée (le script) a déjà un compteur : on fait la différence
    try {
      const doc = await this.parse(record);

      // 5.5c : le garde-fou, AVANT le découpage et les embeddings. Un document refusé n'arrive jamais chez OpenAI.
      const rejection = await this.check(record, doc);
      if (rejection) {
        // S'il remplace une version déjà indexée, les anciens chunks partent aussi : « Refusé » = rien de cherchable.
        await this.chunks.deleteDocumentChunksExcept(doc.id, []);
        await this.documents.markRejected(record.id, record.contentHash, rejection);
        // Dans les logs : l'étape et les TYPES de données. Jamais les valeurs, même masquées.
        this.logger.warn(
          { event: "kb.document.refused", documentId, tenantId: record.tenantId, stage: rejection.stage,
            kinds: rejection.stage === "personal_data" ? rejection.findings.map((f) => f.kind) : undefined,
            durationMs: Math.round(performance.now() - started) },
          "document refusé par le garde-fou d'import",
        );
        return { status: "rejected", rejection };
      }

      const chunks = chunkDocument(doc, { maxChars: MAX_CHARS });
      if (chunks.length === 0) throw new DocumentRejectedError("Le document ne contient aucun texte à indexer");

      // 5.5d : la lecture complète en mode signalement, sur les CHUNKS (ses signalements les désignent par id).
      // record.review déjà là = cette version a été relue à un passage précédent (réessai de la file) : on ne repaie pas.
      if (this.mustCheck(record) && this.guard && !record.review) {
        const review = await this.review(record, chunks);
        await this.documents.saveReview(record.id, record.contentHash, review);
      }

      // 5.7e : le contexte de chaque chunk, APRÈS les garde-fous (rien de refusé ne part au LLM), AVANT les embeddings
      // (le contexte fait partie du texte embeddé). Repris de la base tant que document, chunk et prompt n'ont pas changé.
      const contextual = await contextualizeChunks(doc, chunks, await this.chunks.fingerprints(doc.id), this.contextualizer);
      const context = contextual.report;
      if (context.failed) {
        this.logger.warn(
          { event: "kb.document.context_failed", documentId, error: context.error },
          "contextes non générés : chunks indexés sans contexte",
        );
      }

      const report = await indexDocumentChunks(doc.id, contextual.chunks, this.chunks, embeddings);
      const usageAfter = embeddings.usage;
      const tokens = usageAfter.tokens - usageBefore.tokens;
      const costUsd =
        usageAfter.costUsd === undefined || usageBefore.costUsd === undefined ? undefined : usageAfter.costUsd - usageBefore.costUsd;
      // 5.4b-2 : le rapport est ENREGISTRÉ avec le document (avant : seulement dans les logs), pour l'écran d'admin.
      const current = await this.documents.markIndexed(record.id, record.contentHash, chunks.length, {
        ...report, tokens, costUsd: costUsd ?? null, durationMs: Math.round(performance.now() - started), embeddingModel: embeddings.model,
        context,
      });
      // Le coût se mesure LÀ OÙ le travail se fait : avec une file, ce n'est plus dans le script qu'on lance.
      this.logger.info(
        { event: "kb.document.indexed", documentId, tenantId: record.tenantId, chunks: chunks.length, ...report,
          tokens, costUsd, current, durationMs: Math.round(performance.now() - started),
          contexts: { generated: context.generated, reused: context.reused, failed: context.failed, costUsd: context.costUsd } },
        "document indexé",
      );
      return current
        ? { status: "indexed", chunkCount: chunks.length, report, tokens, costUsd, context } // 5.7f : context pour kb:reindex
        : { status: "skipped", reason: "superseded" };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof DocumentRejectedError) {
        await this.documents.markFailed(record.id, record.contentHash, message);
        this.logger.warn({ event: "kb.document.rejected", documentId, error: message }, "document rejeté");
        return { status: "failed", error: message };
      }
      // 5.1d-1 : une erreur du fournisseur qui ne passera pas en attendant (clé, crédit, requête refusée).
      // On s'arrête TOUT DE SUITE au lieu de réessayer 4 fois pour rien. Le détail technique va dans les logs ;
      // l'admin lit un message qui dit À QUI s'adresser : ce n'est pas son document qui est en cause.
      if (error instanceof EmbeddingError && !error.retryable) {
        await this.documents.markFailed(record.id, record.contentHash, adminMessage(error));
        this.logger.error({ event: "kb.document.provider_error", documentId, kind: error.kind, err: error }, "fournisseur d'embeddings en erreur");
        return { status: "failed", error: adminMessage(error) };
      }
      // 5.5c : pas de verdict du garde-fou. Une panne passagère du LLM (429, 529, réseau) va plus bas : la file réessaie.
      // Une erreur définitive (clé refusée, réponse inutilisable) : 'failed' tout de suite, l'admin peut réimporter.
      if (error instanceof ImportCheckUnavailableError || (error instanceof LlmError && !error.retryable)) {
        const text = "Le contrôle automatique du document n'a pas pu se faire. Réimporte-le ; si ça recommence, préviens l'équipe technique.";
        await this.documents.markFailed(record.id, record.contentHash, text);
        this.logger.error({ event: "kb.document.check_error", documentId, err: error }, "garde-fou d'import indisponible");
        return { status: "failed", error: text };
      }
      // Panne passagère : on ne l'enregistre que si c'est la dernière chance ; sinon la file réessaiera.
      if (isLastAttempt) {
        await this.documents.markFailed(record.id, record.contentHash, "Indexation impossible pour le moment, réessaie plus tard");
      }
      this.logger.error({ event: "kb.document.error", documentId, isLastAttempt, err: error }, "échec d'indexation");
      throw error;
    }
  }

  // 5.5c : QUI passe par le garde-fou ? Les documents importés par le web, tant qu'ils ne sont pas publiés.
  // - Un document du dépôt (kb:import) a été relu en revue de code, comme le code (même logique que le trust).
  // - À la publication, le contenu est le même (publish vérifie l'empreinte) : il a déjà été contrôlé.
  //   Le recontrôler coûterait un appel LLM de plus, et un LLM peut changer d'avis : on refuserait un document relu.
  private mustCheck(record: KnowledgeDocumentRecord): boolean {
    return record.origin === "upload" && record.publishedAt === null;
  }

  private async check(record: KnowledgeDocumentRecord, doc: KnowledgeDocument): Promise<DocumentRejection | null> {
    if (!this.mustCheck(record)) return null;
    if (!this.guard) throw new ImportCheckUnavailableError("garde-fou d'import non configuré pour un document importé par le web");
    return this.guard.check(record.filename, doc.content);
  }

  // 5.5d : la relecture AIDE l'admin, elle ne garde pas la porte (c'est le rôle de check). Si elle échoue,
  // on indexe quand même, mais on l'ENREGISTRE : l'écran dira « relecture complète indisponible ».
  // Les pannes passagères ont déjà été réessayées par RetryingLlmProvider (3 tentatives).
  private async review(record: KnowledgeDocumentRecord, chunks: KnowledgeChunk[]): Promise<DocumentReview> {
    try {
      const review = await this.guard!.review(record.filename, chunks);
      this.logger.info(
        { event: "kb.document.reviewed", documentId: record.id, windows: review.windows, flags: review.flags.length, costUsd: review.costUsd },
        "relecture complète faite",
      );
      return review;
    } catch (error) {
      this.logger.error({ event: "kb.document.review_error", documentId: record.id, err: error }, "relecture complète impossible");
      return { status: "failed", flags: [], windows: 0, model: null, inputTokens: 0, outputTokens: 0, costUsd: null };
    }
  }

  // Les octets en base → un KnowledgeDocument vérifié. Toute erreur ici est DÉFINITIVE.
  private async parse(record: KnowledgeDocumentRecord): Promise<KnowledgeDocument> {
    let doc: KnowledgeDocument;
    try {
      doc = record.contentType === "application/pdf" ? await this.parsePdf(record) : this.parseMarkdown(record);
    } catch (error) {
      // Un PDF scanné, abîmé ou trop long donnera la même erreur demain : définitive, comme un en-tête invalide.
      if (error instanceof DocumentRejectedError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new DocumentRejectedError(error instanceof PdfExtractionError ? `${record.filename} : ${message}` : message);
    }
    // L'en-tête doit dire la même chose que la ligne en base : un document ne change pas d'identité ni de tenant.
    if (doc.id !== record.id) throw new DocumentRejectedError(`${record.filename} : l'id de l'en-tête (${doc.id}) ne correspond pas`);
    if (doc.tenantId !== record.tenantId) throw new DocumentRejectedError(`${record.filename} : le tenant de l'en-tête ne correspond pas`);
    // 5.1d-2 : un document importé par le web n'est PAS fiable tant qu'un 2e admin ne l'a pas publié.
    // On peut seulement restreindre : un document publié qui se déclare « forum » reste non fiable.
    if (record.origin === "upload" && record.publishedAt === null) return { ...doc, trust: "untrusted" };
    return doc;
  }

  private parseMarkdown(record: KnowledgeDocumentRecord): KnowledgeDocument {
    // Un fichier enregistré par un éditeur Windows commence souvent par un BOM (U+FEFF), invisible :
    // sans le retirer, l'en-tête « --- » n'est plus en début de fichier et le document est refusé.
    return parseKnowledgeDocument(record.content.toString("utf8").replace(/^\uFEFF/, ""), record.filename);
  }

  // 5.3c : un PDF = ses métadonnées (colonne metadata, mêmes règles que l'en-tête d'un Markdown)
  // + son texte converti en Markdown (5.3b). Ensuite, le chunker ne voit plus la différence.
  private async parsePdf(record: KnowledgeDocumentRecord): Promise<KnowledgeDocument> {
    if (!record.metadata) throw new DocumentRejectedError(`${record.filename} : métadonnées du PDF manquantes`);
    const meta = parseDocumentMetadata(record.metadata, record.filename);
    const pdf = await extractPdf(new Uint8Array(record.content));
    return toKnowledgeDocument(meta, pdf.markdown);
  }
}

// Ce que l'admin lit dans l'écran d'import (5.2). Jamais le message brut du fournisseur (il peut citer une clé tronquée).
function adminMessage(error: EmbeddingError): string {
  if (error.kind === "invalid_request") {
    return "Le service d'embeddings a refusé ce document (texte trop long ou invalide). Vérifie son contenu.";
  }
  return "Indexation impossible : problème de configuration du serveur (clé ou crédit du service d'embeddings). Préviens l'équipe technique.";
}