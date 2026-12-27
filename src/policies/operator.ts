import type { AuthContext } from "../auth/auth-context.js";

// 8.3b : qui voit les chiffres de TOUS les clients. L'équipe DeskMind, et elle seule : pas l'admin d'un client.
export function canViewTenants(auth: AuthContext): boolean {
  return auth.role === "operator";
}