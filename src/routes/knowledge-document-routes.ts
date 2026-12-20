import { Router } from "express";
import multer from "multer";
import type { createKnowledgeDocumentController } from "../controllers/knowledge-document-controller.js";
import type { CostLimit } from "../middlewares/rate-limit.js";

// Le fichier reste EN MÉMOIRE (pas de dossier temporaire sur le disque du serveur) : il part tout de suite en base.
// La limite de taille est vérifiée PENDANT la réception : un fichier de 1 Go est coupé à 10 Mo, pas lu en entier.
// 5.3c-2 : 2 → 10 Mo, la taille courante d'un PDF avec quelques images.
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 }, defParamCharset: "utf8" });

export function knowledgeDocumentRoutes(controller: ReturnType<typeof createKnowledgeDocumentController>, limit: CostLimit) {
  const router = Router();
  router.get("/", controller.list);
  router.get("/:id", controller.get);
  router.get("/:id/chunks", controller.chunks); // 5.4a : l'explorateur de chunks
  // limit AVANT multer : un utilisateur qui dépasse sa limite n'envoie même pas son fichier jusqu'au bout.
  router.post("/", limit(2), upload.single("file"), controller.upload); // embeddings payés dans le worker
  router.post("/:id/publish", limit(1), controller.publish); // réindexation (avec trust = trusted)
  router.delete("/:id", controller.remove);
  return router;
}