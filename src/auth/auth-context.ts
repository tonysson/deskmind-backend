export type Role = "agent" | "admin";

// L'identité PROUVÉE de l'appelant, extraite d'un jeton vérifié.
export interface AuthContext {
  userId: string;
  tenantId: string;
  role: Role;
}