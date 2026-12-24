import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { NodeSDK } from "@opentelemetry/sdk-node";

// 5.10a : allume les traces, et renvoie de quoi les éteindre proprement.
// Sans OTEL_EXPORTER_OTLP_ENDPOINT, rien ne démarre : l'API marche comme avant (tests, machine sans Jaeger).
export function startTracing(env: NodeJS.ProcessEnv): () => Promise<void> {
  if (!env.OTEL_EXPORTER_OTLP_ENDPOINT) return async () => {};

  const sdk = new NodeSDK({
    serviceName: "deskmind-api",
    traceExporter: new OTLPTraceExporter({ timeoutMillis: 3000 }), // lit lui-même OTEL_EXPORTER_OTLP_ENDPOINT
    // Par défaut, OpenTelemetry ajoute notre id de trace aux requêtes sortantes. OpenAI, Anthropic et Cohere n'en ont pas besoin.
    textMapPropagator: null,
    instrumentations: [
      // Un span par appel fetch : les SDK d'OpenAI, d'Anthropic et de Cohere passent tous par là.
      // L'adresse, le statut et la durée sont notés. PAS le corps : la question et la réponse n'y sont pas.
      new UndiciInstrumentation({
        requestHook: (span, request) => span.updateName(`${request.method} ${new URL(request.origin).hostname}`),
      }),
    ],
  });
  sdk.start();
  return () => sdk.shutdown(); // envoie les derniers spans avant de s'arrêter
}