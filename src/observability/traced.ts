import { type Attributes, type Span, SpanStatusCode, trace } from "@opentelemetry/api";

// Traces éteintes : ce traceur ne fait rien.
export const tracer = trace.getTracer("deskmind");

// 5.10b : exécute fn dans un span à SON nom. Tout ce que fn appelle se range dessous.
// Règle : jamais une question, une réponse ou un prompt dans les attributs.
export function traced<T>(name: string, attributes: Attributes, fn: (span: Span) => Promise<T>): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      markFailed(span, error);
      throw error;
    } finally {
      span.end();
    }
  });
}

// Le TYPE de l'erreur suffit pour la trace : le message complet est dans les logs, et il peut citer la requête.
export function markFailed(span: Span, error: unknown): void {
  span.setStatus({ code: SpanStatusCode.ERROR });
  span.setAttribute("error.type", error instanceof Error ? error.name : "unknown");
}