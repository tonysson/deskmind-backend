// 5.1d-1 : une erreur du fournisseur d'embeddings, TRADUITE dans notre vocabulaire (comme LlmError en leçon 1).
// Le reste du code ne connaît pas les classes d'erreur du SDK OpenAI : il lit `kind` et `retryable`.
export type EmbeddingErrorKind =
  | "auth" // 401 / 403 : clé absente, fausse ou révoquée → réessayer ne sert à rien
  | "quota" // 429 « insufficient_quota » : plus de crédit → réessayer ne sert à rien
  | "invalid_request" // 400 / 404 / 422 : requête refusée (texte trop long, modèle inconnu…)
  | "rate_limited" // 429 : trop de requêtes d'un coup → réessayer PLUS TARD marche
  | "unavailable"; // 5xx, timeout, réseau → réessayer plus tard marche

export class EmbeddingError extends Error {
  constructor(
    readonly kind: EmbeddingErrorKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "EmbeddingError";
  }

  // La question qui compte pour une file de tâches : « est-ce que réessayer peut marcher ? »
  get retryable(): boolean {
    return this.kind === "rate_limited" || this.kind === "unavailable";
  }
}