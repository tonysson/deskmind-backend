import { EmbeddingError } from "../embeddings/embedding-error.js";
import type { MeteredEmbeddingProvider } from "../embeddings/embedding-provider.js";
import { indexDocumentChunks, type IndexReport } from "../knowledge/index-document-chunks.js";
import { chunkDocument } from "../knowledge/chunk-document.js";
import { extractPdf, PdfExtractionError } from "../knowledge/extract-pdf.js";
import { parseDocumentMetadata, parseKnowledgeDocument, toKnowledgeDocument } from "../knowledge/parse-document.js";
import type { Logger } from "../observability/logger.js";
import type { KnowledgeChunkRepository } from "../repositories/knowledge-chunk-repository.js";
import type { KnowledgeDocumentRecord, KnowledgeDocumentRepository } from "../repositories/knowledge-document-repository.js";
import type { KnowledgeDocument } from "../types/knowledge.js";

// Une erreur DÉFINITIVE : le document lui-même est mauvais (en-tête invalide, mauvais tenant…).
// Réessayer ne servirait à rien : le même fichier donnera la même erreur. Le message est montré à l'admin.
export class DocumentRejectedError extends Error {}

export type IndexDocumentOutcome =
  | { status: "indexed"; chunkCount: number; report: IndexReport; tokens: number; costUsd: number | undefined }
  | { status: "failed"; error: string } // rejeté : erreur définitive, enregistrée sur le document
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
  ) {}

  async indexDocument(documentId: string, { isLastAttempt = true }: IndexDocumentOptions = {}): Promise<IndexDocumentOutcome> {
    const record = await this.documents.findById(documentId);
    if (!record) return { status: "skipped", reason: "missing" }; // supprimé entre-temps : rien à faire

    // On travaille sur UNE version précise du fichier (son empreinte). Si la ligne ne la contient plus, on s'arrête.
    if (!(await this.documents.markProcessing(record.id, record.contentHash))) {
      return { status: "skipped", reason: "superseded" };
    }

    const started = performance.now();
    const embeddings = this.newEmbeddings();
    const usageBefore = embeddings.usage; // une instance partagée (le script) a déjà un compteur : on fait la différence
    try {
      const doc = await this.parse(record);
      const chunks = chunkDocument(doc, { maxChars: MAX_CHARS });
      if (chunks.length === 0) throw new DocumentRejectedError("Le document ne contient aucun texte à indexer");

      const report = await indexDocumentChunks(doc.id, chunks, this.chunks, embeddings);
      const usageAfter = embeddings.usage;
      const tokens = usageAfter.tokens - usageBefore.tokens;
      const costUsd =
        usageAfter.costUsd === undefined || usageBefore.costUsd === undefined ? undefined : usageAfter.costUsd - usageBefore.costUsd;
      // 5.4b-2 : le rapport est ENREGISTRÉ avec le document (avant : seulement dans les logs), pour l'écran d'admin.
      const current = await this.documents.markIndexed(record.id, record.contentHash, chunks.length, {
        ...report, tokens, costUsd: costUsd ?? null, durationMs: Math.round(performance.now() - started), embeddingModel: embeddings.model,
      });
      // Le coût se mesure LÀ OÙ le travail se fait : avec une file, ce n'est plus dans le script qu'on lance.
      this.logger.info(
        { event: "kb.document.indexed", documentId, tenantId: record.tenantId, chunks: chunks.length, ...report,
          tokens, costUsd, current, durationMs: Math.round(performance.now() - started) },
        "document indexé",
      );
      return current
        ? { status: "indexed", chunkCount: chunks.length, report, tokens, costUsd }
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
      // Panne passagère : on ne l'enregistre que si c'est la dernière chance ; sinon la file réessaiera.
      if (isLastAttempt) {
        await this.documents.markFailed(record.id, record.contentHash, "Indexation impossible pour le moment, réessaie plus tard");
      }
      this.logger.error({ event: "kb.document.error", documentId, isLastAttempt, err: error }, "échec d'indexation");
      throw error;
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