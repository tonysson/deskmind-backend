import { randomUUID } from "node:crypto";
import { context as otelContext, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import type { RequestHandler } from "express";
import type { Logger } from "../observability/logger.js";
import { runWithContext, type RequestContext } from "../observability/request-context.js";

// 5.10a : si les traces sont éteintes, ce traceur ne fait rien (et ne coûte rien).
const tracer = trace.getTracer("deskmind");

const SAFE_ID = /^[\w-]{1,64}$/;

export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    // On réutilise l'id envoyé par l'appelant (front, load balancer) s'il est propre, sinon on en crée un.
    const incoming = req.header("x-request-id");
    const requestId = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader("x-request-id", requestId);

    const context: RequestContext = { requestId };
    const started = performance.now();
    // 5.10a : le span RACINE. Tout ce qui se passe pendant la requête (recherche, LLM…) se rangera dessous.
    const span = tracer.startSpan(req.method, { kind: SpanKind.SERVER });

    // "close" se déclenche TOUJOURS : réponse terminée normalement OU client parti en cours de route.
    // ("finish", lui, ne se déclenche pas si le client coupe la connexion avant la fin.)
    res.on("close", () => {
      const aborted = !res.writableFinished;
      logger[aborted ? "warn" : "info"](
        {
          event: "http.request",
          ...context,
          method: req.method,
          path: req.originalUrl.split("?")[0], // sans la query string, qui peut contenir des données sensibles
          status: res.statusCode,
          durationMs: Math.round(performance.now() - started),
          ...(aborted && { aborted: true }),
        },
        aborted ? "requête HTTP interrompue par le client" : "requête HTTP",
      );
      // 5.10a : le nom utilise le MODÈLE de la route (/conversations/:id), pas l'adresse : sinon, un nom par conversation.
      if (req.route) span.updateName(`${req.method} ${req.baseUrl}${req.route.path === "/" ? "" : req.route.path}`);
      span.setAttributes({
        "http.response.status_code": res.statusCode,
        "deskmind.request_id": requestId, // le même id que dans les logs : on passe de l'un à l'autre
        "deskmind.aborted": aborted,
        ...(context.tenantId && { "deskmind.tenant_id": context.tenantId }),
      });
      if (res.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    });

    otelContext.with(trace.setSpan(otelContext.active(), span), () => runWithContext(context, next));
  };
}