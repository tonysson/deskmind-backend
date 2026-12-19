// 5.2d : la pagination PAR CURSEUR (« keyset »), commune à toutes les listes longues.
//
// Pourquoi pas ?page=3 (LIMIT/OFFSET) :
//   - OFFSET 5000 = Postgres lit et JETTE 5 000 lignes avant de renvoyer les 25 suivantes (de plus en plus lent) ;
//   - si une ligne est ajoutée pendant qu'on pagine, tout se décale : un élément apparaît deux fois ou jamais.
// Avec un curseur : « donne-moi les 25 suivants APRÈS (date, id) ». L'index va droit au bon endroit, et
// une insertion en tête de liste ne décale rien de ce qui vient après.

export interface Page<T> {
  items: T[];
  nextCursor: string | null; // null = c'était la dernière page
  prevCursor: string | null; // 5.2e : null = c'était la première page
}

// 5.2e : on peut paginer dans les DEUX sens. « after » = la page suivante (plus anciens),
// « before » = la page précédente (plus récents). Le même curseur sert dans les deux cas.
export type PageDirection = "after" | "before";

// La position d'un élément dans le tri : sa clé de tri + son id (départage deux éléments de même date).
export interface PageKey {
  sortKey: string; // la date EXACTE, en texte, telle que Postgres l'écrit (microsecondes comprises, voir le repository)
  id: string;
}

// Le curseur est OPAQUE pour le client : du base64url. Il ne doit pas le construire ni le comprendre,
// seulement le renvoyer. (Il n'est pas signé : le modifier ne permet que de naviguer dans SES propres données,
// le filtre par tenant est toujours appliqué côté serveur.)
export function encodeCursor(key: PageKey): string {
  return Buffer.from(JSON.stringify([key.sortKey, key.id]), "utf8").toString("base64url");
}

// null = curseur invalide (abîmé, inventé) : l'appelant répond 400.
export function decodeCursor(cursor: string): PageKey | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [sortKey, id] = value as unknown[];
    if (typeof sortKey !== "string" || typeof id !== "string" || Number.isNaN(Date.parse(sortKey))) return null;
    return { sortKey, id };
  } catch {
    return null;
  }
}