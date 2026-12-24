import { context, type Span, trace } from "@opentelemetry/api";
import { markFailed, traced, tracer } from "../observability/traced.js";
import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent, LlmStreamProvider } from "./llm-provider.js";
import { estimateCostUsd } from "./pricing.js";

// 5.10b : un span au nom de l'OPÉRATION (kb.rewrite_query, kb.ask…) autour de chaque appel LLM, avec son coût.
// Un décorateur, comme Metered et Retrying : le reste du code ne sait pas qu'il est tracé.
export class TracedLlmProvider implements LlmProvider {
  readonly name: string;

  constructor(private readonly inner: LlmProvider) {
    this.name = inner.name;
  }

  complete(request: LlmRequest): Promise<LlmResponse> {
    return traced(request.operation ?? "llm.unknown", {}, async (span) => {
      const response = await this.inner.complete(request);
      describe(span, response);
      return response;
    });
  }
}

// La même chose pour un flux. Le span reste ouvert jusqu'au dernier mot, et note quand le PREMIER est arrivé.
export class TracedLlmStreamProvider implements LlmStreamProvider {
  readonly name: string;

  constructor(private readonly inner: LlmStreamProvider) {
    this.name = inner.name;
  }

  async *stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamEvent> {
    const started = performance.now();
    const span = tracer.startSpan(request.operation ?? "llm.unknown");
    // Un générateur s'arrête à chaque yield : on remet NOTRE span en place à chaque reprise,
    // sinon l'appel HTTP d'Anthropic se rangerait à côté, et pas dessous.
    const here = trace.setSpan(context.active(), span);
    const events = context.with(here, () => this.inner.stream(request, signal)[Symbol.asyncIterator]());
    let firstTokenSeen = false;
    try {
      for (;;) {
        const next = await context.with(here, () => events.next());
        if (next.done) return;
        if (next.value.type === "text_delta" && !firstTokenSeen) {
          firstTokenSeen = true;
          span.setAttribute("deskmind.first_token_ms", Math.round(performance.now() - started));
        }
        if (next.value.type === "done") describe(span, next.value.response);
        yield next.value;
      }
    } catch (error) {
      markFailed(span, error);
      throw error;
    } finally {
      // Passe ici aussi quand l'appelant s'en va au milieu du flux : on ferme l'appel, puis le span.
      await context.with(here, () => events.return?.());
      span.end();
    }
  }
}

function describe(span: Span, { model, usage }: LlmResponse): void {
  const costUsd = estimateCostUsd(model, usage);
  span.setAttributes({
    "deskmind.model": model,
    "deskmind.input_tokens": usage.inputTokens,
    "deskmind.output_tokens": usage.outputTokens,
    ...(costUsd !== undefined && { "deskmind.cost_usd": costUsd }), // modèle sans tarif connu : pas de faux zéro
  });
}