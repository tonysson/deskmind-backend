import type { JobWithMetadata, PgBoss } from "pg-boss";
import type { Logger } from "../observability/logger.js";
import { runWithContext } from "../observability/request-context.js";
import type { KnowledgeIngestionService } from "../services/knowledge-ingestion-service.js";

// 5.1c : la file « indexe le document X ». Un SEUL fichier connaît son nom et ses réglages :
// le producteur (script, puis route en 5.1d) et le consommateur (le worker) les lisent ici.
export const INDEX_DOCUMENT_QUEUE = "kb-index-document";

export interface IndexDocumentJob {
  documentId: string; // juste l'id : le contenu est en base. Une tâche légère, et toujours la DERNIÈRE version.
}

// Le contrat vu par le producteur : « mets ce document en file ». Il ne sait pas que c'est pg-boss.
export interface IndexingQueue {
  enqueue(documentId: string): Promise<void>;
}

const QUEUE_OPTIONS = {
  // stately + singletonKey = documentId : AU PLUS une tâche en attente ET une en cours par document.
  // Importer 5 fois le même fichier pendant qu'il s'indexe ne crée qu'UNE tâche de plus, pas 5.
  policy: "stately",
  retryLimit: 4, // 1 tentative + 4 réessais
  retryDelay: 5, // 5 s, puis ≈ 10, 20, 40 s (backoff avec hasard)…
  retryBackoff: true,
  retryDelayMax: 120, // … jamais plus de 2 min entre deux essais
  expireInSeconds: 300, // une tentative de plus de 5 min est considérée comme perdue (worker tué) → réessai
} as const;

export class PgBossIndexingQueue implements IndexingQueue {
  private constructor(private readonly boss: PgBoss) {}

  // createQueue ne fait rien si la file existe déjà : on peut l'appeler à chaque démarrage.
  static async create(boss: PgBoss): Promise<PgBossIndexingQueue> {
    await boss.createQueue(INDEX_DOCUMENT_QUEUE, QUEUE_OPTIONS);
    return new PgBossIndexingQueue(boss);
  }

  async enqueue(documentId: string): Promise<void> {
    // null = une tâche identique attend déjà. Ce n'est pas une erreur : elle lira la dernière version en base.
    await this.boss.send(INDEX_DOCUMENT_QUEUE, { documentId } satisfies IndexDocumentJob, { singletonKey: documentId });
  }
}

// Ce que pg-boss nous donne d'une tâche : son contenu, et à quelle tentative on en est.
export interface IndexJobAttempt {
  id: string; // 7.5c : l'id de la tâche, qui sert de requestId dans les logs
  data: IndexDocumentJob;
  retryCount: number; // 0 à la 1re tentative
  retryLimit: number;
}

// Le travail d'UNE tentative. Séparé du worker pour être testé sans pg-boss.
// Lancer une erreur = « réessaie plus tard » ; se terminer = « c'est fini » (réussi OU rejeté définitivement).
export async function runIndexJob(job: IndexJobAttempt, ingestion: KnowledgeIngestionService): Promise<void> {
  const isLastAttempt = job.retryCount >= job.retryLimit;
  // 7.5c : ici, pas de requête HTTP, donc pas de middleware pour ouvrir le contexte. La tâche ouvre le sien.
  // Un contexte PAR tâche : 4 documents de 4 clients s'indexent en même temps sans mélanger leurs dépenses.
  await runWithContext({ requestId: job.id }, () => ingestion.indexDocument(job.data.documentId, { isLastAttempt }));
}

// Le CONSOMMATEUR : branche runIndexJob sur la file. Appelé seulement par src/worker.ts.
export async function startIndexingWorker(
  boss: PgBoss,
  ingestion: KnowledgeIngestionService,
  logger: Logger,
  { concurrency = 4 }: { concurrency?: number } = {},
): Promise<void> {
  await boss.createQueue(INDEX_DOCUMENT_QUEUE, QUEUE_OPTIONS);
  await boss.work(
    INDEX_DOCUMENT_QUEUE,
    {
      includeMetadata: true, // pour avoir retryLimit
      localConcurrency: concurrency, // N documents indexés en parallèle (des appels OpenAI qui attendent le réseau)
      pollingIntervalSeconds: 1,
    },
    async ([job]: JobWithMetadata<IndexDocumentJob>[]) => {
      if (!job) return;
      logger.info({ event: "kb.job.start", documentId: job.data.documentId, attempt: job.retryCount + 1 }, "tâche prise");
      await runIndexJob(job, ingestion);
    },
  );
}