import type { AuthContext } from "../auth/auth-context.js";

// 9.5c : qui voit la qualité des réponses de l'agent ? Ceux qui encadrent le support, et les admins.
export function canViewAgentQuality(auth: AuthContext): boolean {
  return auth.role === "team_lead" || auth.role === "head_of_support" || auth.role === "admin";
}