import type { AuthContext } from "../auth/auth-context.js";

// 8.3b : qui voit les chiffres de TOUS les clients. L'équipe DeskMind, et elle seule : pas l'admin d'un client.
export function canViewTenants(auth: AuthContext): boolean {
  return auth.role === "operator";
}

// 8.5g : qui ouvre et ferme l'accès des personnes d'un client. Un droit à part : demain, ce sera peut-être aussi l'admin
// du client, pour sa propre équipe.
export function canManageMembers(auth: AuthContext): boolean {
  return auth.role === "operator";
}