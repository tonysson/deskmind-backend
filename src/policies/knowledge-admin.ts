import type { AuthContext } from "../auth/auth-context.js";

// 5.1d-2 : qui peut gérer la base de connaissances de son tenant (importer, publier, supprimer).
// Une fonction PURE, comme policies/approval.ts : testable sans HTTP ni base.
export function canManageKnowledge(auth: AuthContext): boolean {
  return auth.role === "admin";
}

export type PublishRefusal = "not_admin" | "self_publication";

// Les 4 yeux : celui qui a importé un document ne peut pas le rendre fiable lui-même.
// Un compte admin volé (ou une erreur de bonne foi) ne suffit donc pas à faire lire un texte au modèle.
export function canPublish(auth: AuthContext, doc: { uploadedBy: string }): { allowed: true } | { allowed: false; reason: PublishRefusal } {
  if (!canManageKnowledge(auth)) return { allowed: false, reason: "not_admin" };
  if (doc.uploadedBy === auth.userId) return { allowed: false, reason: "self_publication" };
  return { allowed: true };
}