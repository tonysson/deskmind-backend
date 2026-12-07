// Transforme un texte en liste de « termes » comparables : c'est la base de la recherche par mots-clés.

// Mots trop fréquents pour aider à distinguer un passage d'un autre.
const STOP_WORDS = new Set(
  ("le la les un une des du de d l a au aux et ou en est sont pour par sur dans avec sans ce cette ces " +
    "qui que quoi dont il elle on nous vous ils elles je tu se s n ne pas plus mon ma mes ton ta tes son sa ses " +
    "leur leurs y the of to and is are for on in it be can").split(" "),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD") // "é" devient "e" + accent séparé…
    .replace(/[̀-ͯ]/g, "") // …que l'on supprime : "facturé" et "facture" se rejoignent
    .split(/[^a-z0-9]+/) // tout ce qui n'est ni lettre ni chiffre sépare deux termes
    .filter((term) => term.length > 0 && !STOP_WORDS.has(term));
}