import { Router } from "express";
import type { createConversationController } from "../controllers/conversation-controller.js";

// Gratuit (aucun appel LLM) : pas de limite de coût ici.
export function conversationRoutes(controller: ReturnType<typeof createConversationController>) {
  const router = Router();
  router.get("/", controller.list); // ?limit=20&after=…  la plus récente d'abord
  router.get("/:id/exchanges", controller.exchanges); // ?limit=20&after=…  le dernier échange d'abord
  router.delete("/:id", controller.remove); // 5.9c-4
  // 5.9d : PUT et pas POST : il y a UN avis par réponse, on le pose ou on le remplace.
  router.put("/:id/exchanges/:exchangeId/feedback", controller.rate);
  router.delete("/:id/exchanges/:exchangeId/feedback", controller.unrate);
  return router;
}