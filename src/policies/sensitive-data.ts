// Masque les données sensibles DÈS L'ENTRÉE, avant que le texte ne voyage : vers le LLM (Anthropic),
// vers les embeddings (OpenAI), dans les logs, dans les fichiers d'éval. Principe de minimisation :
// ce dont l'IA n'a pas besoin pour aider ne doit pas quitter notre système.
// Fonction pure, comme output-policy.ts : rapide, gratuite, testable.
//
// Ce qu'on masque : les moyens de paiement et les secrets. Ce qu'on GARDE : e-mail, téléphone, nom.
// Le support en a besoin, et les outils les lisent de toute façon dans le CRM, filtrés par client.

export type SensitiveKind = "card" | "iban" | "api_key" | "password";

export interface Redacted {
  text: string;
  kinds: SensitiveKind[]; // ce qu'on a masqué (sans doublon) : pour les logs, jamais les valeurs
}

// IBAN : 2 lettres de pays, 2 chiffres de contrôle, puis 11 à 30 lettres ou chiffres (espaces permis).
// On le cherche AVANT la carte : un IBAN contient de longues suites de chiffres.
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/g;
// Carte : 13 à 19 chiffres, séparés ou non par des espaces ou des tirets.
// Pas de contrôle de Luhn, EXPRÈS : les cartes du kit (et une carte mal recopiée) ne le passent pas.
// Prix : un SIRET (14 chiffres) sera masqué à tort. On préfère masquer un SIRET que laisser passer une carte.
// (?<!\d) et (?!\d) plutôt que \b : « carte4970… » colle la carte à un mot, et \b n'y voit pas de frontière (3.7g).
const CARD = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g;
// 5.5a : exportée, l'import de documents la réutilise (une clé dans un document = un secret qui fuit).
export const API_KEY = /\bfk_(?:live|test)_[A-Za-z0-9]{6,}\b/g;
// Mot de passe : « mot de passe : X », « password = X »… le séparateur explicite suffit.
const PASSWORD_EXPLICIT = /\b(mot de passe|password|mdp)(\s*(?:est|is|:|=)\s*)(\S+)/gi;
// Sans séparateur (« mon mot de passe Soleil2026! ») : seulement si la valeur a un chiffre ou un symbole,
// sinon « j'ai oublié mon mot de passe hier » perdrait le mot « hier ».
const PASSWORD_BARE = /\b(mot de passe|password|mdp)(\s+)(?=\S*[\d!@#$%^&*?])(\S+)/gi;

export function redactSensitive(text: string): Redacted {
  const kinds = new Set<SensitiveKind>();
  const mark = (kind: SensitiveKind, replacement: string) => {
    kinds.add(kind);
    return replacement;
  };

  const out = text
    .replace(IBAN, () => mark("iban", "[IBAN masqué]"))
    // On garde les 4 derniers chiffres : « la carte qui finit par 9012 » aide le support, et c'est autorisé (PCI DSS).
    .replace(CARD, (card) => mark("card", `[carte •••• ${card.replace(/\D/g, "").slice(-4)}]`))
    .replace(API_KEY, () => mark("api_key", "[clé API masquée]"))
    .replace(PASSWORD_EXPLICIT, (_all, word: string, sep: string) => mark("password", `${word}${sep}[masqué]`))
    .replace(PASSWORD_BARE, (_all, word: string, sep: string) => mark("password", `${word}${sep}[masqué]`));

  return { text: out, kinds: [...kinds] };
}