import { Router } from "express";
import type { createFeedbackController } from "../controllers/feedback-controller.js";

// Gratuit (aucun appel LLM) : pas de limite de coût ici.
export function feedbackRoutes(controller: ReturnType<typeof createFeedbackController>) {
  const router = Router();
  router.get("/", controller.list); // ?limit=20&after=…  le dernier 👎 d'abord
  router.put("/:exchangeId/reviewed", controller.markReviewed); // PUT : le refaire ne change rien
  return router;
}