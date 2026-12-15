import type { ErrorRequestHandler } from "express";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "../errors.js";
import { LlmError } from "../llm/llm-error.js";
import type { Logger } from "../observability/logger.js";
import { currentContext } from "../observability/request-context.js";

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, _req, res, _next) => {
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "Requête trop volumineuse" });
      return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: "JSON invalide" });
      return;
    }
    if (err instanceof UnauthorizedError) {
      res.status(401).json({ error: err.message });
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: err.message });
      return;
    }
    if (err instanceof ConflictError) {
      res.status(409).json({ error: err.message });
      return;
    }
    if (err instanceof NotFoundError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof ValidationError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof LlmError) {
      // Le détail va dans les logs, JAMAIS dans la réponse au client.
      logger.error({ event: "llm.error", ...currentContext(), kind: err.kind, err }, "le LLM a échoué");
      res.status(503).json({ error: "L'assistant IA est momentanément indisponible. Réessayez dans un instant." });
      return;
    }
    logger.error({ event: "http.error", ...currentContext(), err }, "erreur inattendue");
    res.status(500).json({ error: "Erreur interne" });
  };
}