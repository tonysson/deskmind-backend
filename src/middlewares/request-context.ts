import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import type { Logger } from "../observability/logger.js";
import { runWithContext, type RequestContext } from "../observability/request-context.js";

const SAFE_ID = /^[\w-]{1,64}$/;

export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    // On réutilise l'id envoyé par l'appelant (front, load balancer) s'il est propre, sinon on en crée un.
    const incoming = req.header("x-request-id");
    const requestId = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader("x-request-id", requestId);

    const context: RequestContext = { requestId };
    const started = performance.now();

        // "close" se déclenche TOUJOURS : réponse terminée normalement OU client parti en cours de route.
    // ("finish", lui, ne se déclenche pas si le client coupe la connexion avant la fin.)
    res.on("close", () => {
      const aborted = !res.writableFinished;
      logger[aborted ? "warn" : "info"](
        {
          event: "http.request",
          ...context,
          method: req.method,
          path: req.originalUrl.split("?")[0],
          status: res.statusCode,
          durationMs: Math.round(performance.now() - started),
          ...(aborted && { aborted: true }),
        },
        aborted ? "requête HTTP interrompue par le client" : "requête HTTP",
      );
    });

    runWithContext(context, next);
  };
}