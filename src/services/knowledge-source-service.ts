import { NotFoundError } from "../errors.js";
import type { SearchFilter } from "../retrieval/retriever.js";
import type { KnowledgeChunk } from "../types/knowledge.js";

// Ce dont le service a besoin pour lire un chunk (PgKnowledgeChunkRepository le fait ; un faux en test).
export interface KnowledgeChunkReader {
  findById(id: string, tenantId: string, audiences: KnowledgeChunk["audience"][]): Promise<KnowledgeChunk | null>;
}

// Ce que le front reçoit pour une source citée : de quoi VÉRIFIER une réponse, rien de plus.
export interface KnowledgeSource {
  id: string;
  title: string;
  section: string;
  audience: KnowledgeChunk["audience"];
  text: string;
}

// 4.4b : « d'où vient cette phrase ? ». L'utilisateur clique sur un renvoi et lit le passage exact.
export class KnowledgeSourceService {
  constructor(private readonly chunks: KnowledgeChunkReader) {}

  async get(chunkId: string, filter: SearchFilter): Promise<KnowledgeSource> {
    const chunk = await this.chunks.findById(chunkId, filter.tenantId, filter.audiences);
    // Inexistant OU interdit : la même réponse. On ne révèle pas qu'un document existe ailleurs.
    if (!chunk) throw new NotFoundError("Source introuvable");
    return { id: chunk.id, title: chunk.title, section: chunk.section, audience: chunk.audience, text: chunk.text };
  }
}