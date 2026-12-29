import { Router } from "express";
import multer from "multer";
import type { createTicketAttachmentController } from "../controllers/ticket-attachment-controller.js";
import type { CostLimit } from "../middlewares/rate-limit.js";

// Comme les documents (5.1d) : en mémoire, et coupé pendant la réception au-delà de 10 Mo.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

// 9.2a : /tickets/:id/attachments
// Deux limites (9.2b) : rateLimit compte les requêtes ; aiLimit refuse aussi quand le budget d'IA du client est épuisé (7.5b).
export function ticketAttachmentRoutes(controller: ReturnType<typeof createTicketAttachmentController>, rateLimit: CostLimit, aiLimit: CostLimit) {
  const router = Router();
  router.get("/:id/attachments", controller.list);
  router.get("/:id/attachments/:attachmentId", controller.content);
  router.post("/:id/attachments", rateLimit(1), upload.single("file"), controller.add); // redessiner une image occupe le processeur
  router.post("/:id/attachments/:attachmentId/facts", aiLimit(1), controller.readFacts); // 9.2b
  return router;
}