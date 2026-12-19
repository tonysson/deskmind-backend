import { Router } from "express";
import type { createMeController } from "../controllers/me-controller.js";

export function meRoutes(controller: ReturnType<typeof createMeController>) {
  const router = Router();
  router.get("/", controller.get); // gratuit : aucun appel LLM
  return router;
}
