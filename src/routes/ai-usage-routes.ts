import { Router } from "express";
import type { createAiUsageController } from "../controllers/ai-usage-controller.js";

// Gratuit (aucun appel à l'IA), donc pas de limit() : au plafond, l'admin doit pouvoir voir POURQUOI c'est coupé.
export function aiUsageRoutes(controller: ReturnType<typeof createAiUsageController>) {
  const router = Router();
  router.get("/", controller.currentMonth);
  return router;
}