import type { AuthContext } from "../auth/auth-context.js";

// 7.6 : qui peut voir ce que son entreprise dépense en IA. Un droit à part de « gérer la base de connaissances » :
// aujourd'hui les deux vont à l'admin, demain ce sera peut-être quelqu'un de la comptabilité.
export function canViewAiUsage(auth: AuthContext): boolean {
  return auth.role === "admin";
}