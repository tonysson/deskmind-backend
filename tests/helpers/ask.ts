import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import type { Retriever, SearchFilter, SearchResult } from "../../src/retrieval/retriever.js";
import { AskService } from "../../src/services/ask-service.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

// Un faux Retriever : renvoie toujours les mêmes chunks, et note le filtre reçu.
export class StubRetriever implements Retriever {
  readonly mode = "stub";
  readonly filters: SearchFilter[] = [];
  constructor(private readonly chunks: KnowledgeChunk[] = []) {}
  async search(_query: string, filter: SearchFilter): Promise<SearchResult[]> {
    this.filters.push(filter);
    return this.chunks.map((c) => ({ chunk: c, score: 1 }));
  }
}

// Pour les tests qui ne s'intéressent pas à /ask mais doivent construire l'application.
export function unusedAskService(): AskService {
  const llm = new FakeLlmProvider();
  return new AskService(new StubRetriever(), llm, llm);
}