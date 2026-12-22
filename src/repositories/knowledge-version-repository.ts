import type pg from "pg";

// 5.8a : la version de ce que l'assistant peut lire, pour UN tenant. PostgreSQL l'augmente tout seul (triggers de la
// migration 1798000000000) : ici, on ne fait que LIRE. Aucune méthode « augmenter » : personne ne peut l'oublier.
export interface KnowledgeVersionRepository {
  current(tenantId: string): Promise<string>;
}

export class PgKnowledgeVersionRepository implements KnowledgeVersionRepository {
  constructor(private readonly db: Pick<pg.Pool, "query">) {}

  // Un bigint arrive en TEXTE avec pg (il peut dépasser les entiers exacts de JavaScript). On le garde tel quel :
  // on ne calcule jamais avec, on compare seulement « pareil ou différent ».
  async current(tenantId: string): Promise<string> {
    const { rows } = await this.db.query<{ version: string }>(
      "SELECT version FROM knowledge_versions WHERE tenant_id = $1",
      [tenantId],
    );
    return rows[0]?.version ?? "0"; // rien n'a changé depuis la migration
  }
}