// Les rôles connus de l'application. Un tableau `as const` sert à la fois de type ET de liste à l'exécution
// (pour valider un jeton ou un argument de script).
export const ROLES = ["agent", "team_lead", "head_of_support", "admin", "operator"] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

// L'identité PROUVÉE de l'appelant, extraite d'un jeton vérifié.
export interface AuthContext {
  userId: string;
  tenantId: string;
  role: Role;
}