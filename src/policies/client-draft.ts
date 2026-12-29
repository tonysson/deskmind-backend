// 9.2d : l'agent du support a besoin des sources ([factura/cgv…#4]) dans l'Analyse. Le client, non : ce sont nos noms de fichiers.
// Le prompt le demande, ce code le garantit.
const DRAFT_LABEL = /brouillon pour le client/i;
// [factura/cgv#4], ou plusieurs : [factura/cgv#4, factura/faq#1]. Pas un lien Markdown : (?!\() écarte [texte](adresse).
const ID = String.raw`[a-z0-9-]+\/[a-z0-9-]+(?:#\d+)?`;
const REFERENCES = new RegExp(String.raw`\s*\[${ID}(?:\s*[,;]\s*${ID})*\](?!\()`, "gi");

// Retire les références de ce qui suit « Brouillon pour le client ». Sans cette partie, on ne touche à rien.
export function removeDraftReferences(answer: string): string {
  const draftAt = answer.search(DRAFT_LABEL);
  if (draftAt === -1) return answer;
  return answer.slice(0, draftAt) + answer.slice(draftAt).replace(REFERENCES, "");
}