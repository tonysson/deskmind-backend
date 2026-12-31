import type { UserDirectory } from "../../src/repositories/user-repository.js";

// Un annuaire en mémoire. Vide par défaut : personne n'est connu, tous les e-mails valent null.
export function directory(emails: Record<string, string> = {}): UserDirectory {
  return {
    emailsOf: async (_tenantId, userIds) => new Map(userIds.flatMap((id) => (emails[id] ? [[id, emails[id]] as const] : []))),
  };
}