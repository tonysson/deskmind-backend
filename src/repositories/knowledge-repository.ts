import type { Audience, KnowledgeDocument } from "../types/knowledge.js";

export interface KnowledgeRepository {
  // `audiences` : ce que l'appelant a le droit de voir. Le filtre est ICI, comme pour les tickets.
  list(tenantId: string, audiences: Audience[]): Promise<KnowledgeDocument[]>;
}

export class InMemoryKnowledgeRepository implements KnowledgeRepository {
  constructor(private readonly documents: KnowledgeDocument[]) {}

  async list(tenantId: string, audiences: Audience[]): Promise<KnowledgeDocument[]> {
    return this.documents.filter((doc) => doc.tenantId === tenantId && audiences.includes(doc.audience));
  }
}