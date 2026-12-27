import type { AuthContext, Role } from "../auth/auth-context.js";
import type { SearchFilter } from "../retrieval/retriever.js";
import type { Audience } from "../types/knowledge.js";

// Ce que chaque rôle a le DROIT de lire dans la base de connaissances.
// Record<Role, …> : le jour où on ajoute un rôle, TypeScript refuse de compiler tant qu'on n'a pas décidé ici.
const AUDIENCES_BY_ROLE: Record<Role, Audience[]> = {
  agent: ["public", "internal"],
  operator: [], // 8.3b : aucun document, même par erreur
  team_lead: ["public", "internal"],
  head_of_support: ["public", "internal"],
  admin: ["public", "internal"],
};

// "all" : tout ce que mon rôle permet. "public" : seulement ce qu'on peut montrer au client final
// (l'agent prépare une réponse qu'il va copier dans un e-mail au client).
export type AskScope = "all" | "public";

// Le filtre de sécurité de la recherche. Il vient du JETON (tenant, rôle), jamais de la question.
// La requête peut RESTREINDRE (scope "public"), jamais ÉLARGIR.
export function knowledgeFilterFor(auth: AuthContext, scope: AskScope): SearchFilter {
  const allowed = AUDIENCES_BY_ROLE[auth.role];
  const audiences = scope === "public" ? allowed.filter((a) => a === "public") : allowed;
  return { tenantId: auth.tenantId, audiences };
}