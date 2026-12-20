import type { ErrorRequestHandler } from "express";
import multer from "multer";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "../errors.js";
import { LlmError } from "../llm/llm-error.js";
import type { Logger } from "../observability/logger.js";
import { currentContext } from "../observability/request-context.js";

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, _req, res, _next) => {
    // Les erreurs du lecteur JSON d'Express (body-parser) : la faute est au CLIENT, pas au serveur.
    // Sans ce cas, un corps trop gros ou mal formé finissait en 500 « Erreur interne » (et polluait les logs d'erreurs).
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "Requête trop volumineuse" });
      return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: "JSON invalide" });
      return;
    }
    // 5.1d-2 : les erreurs de réception d'un fichier (multer). Trop gros → 413 ; le reste (2 fichiers,
    // mauvais nom de champ…) → 400. Sans ce cas, elles finissaient en 500.
    if (err instanceof multer.MulterError) {
      const tooLarge = err.code === "LIMIT_FILE_SIZE";
      res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? "Fichier trop volumineux (10 Mo maximum)" : "Envoi de fichier invalide" });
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