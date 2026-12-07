export type LlmErrorKind =
  | "rate_limited" // 429 : trop de requêtes
  | "overloaded" // 529 / 5xx : le fournisseur est surchargé ou en panne
  | "timeout" // pas de réponse à temps
  | "network" // connexion impossible
  | "auth" // 401 / 403 : clé invalide
  | "bad_request" // 400 : notre requête est mauvaise
  | "invalid_output" // réponse reçue mais inutilisable (coupée, vide…)
  | "aborted" // l'appel a été annulé (l'utilisateur est parti)
  | "unknown";

const RETRYABLE: LlmErrorKind[] = ["rate_limited", "overloaded", "timeout", "network"];

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly retryAfterMs: number | undefined;

  constructor(kind: LlmErrorKind, message: string, options: { retryAfterMs?: number; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "LlmError";
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs;
  }

  get retryable(): boolean {
    return RETRYABLE.includes(this.kind);
  }
}