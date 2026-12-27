import { Router } from "express";
import type { createOperatorController } from "../controllers/operator-controller.js";

// 8.3b : les écrans de l'équipe DeskMind. Gratuit (aucun appel à l'IA), donc pas de limit().
export function operatorRoutes(controller: ReturnType<typeof createOperatorController>) {
  const router = Router();
  router.get("/tenants", controller.tenants);
  return router;
}