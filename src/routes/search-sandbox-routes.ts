import { Router } from "express";
import type { createSearchSandboxController } from "../controllers/search-sandbox-controller.js";
import type { CostLimit } from "../middlewares/rate-limit.js";

// 5.4c-1 : POST /knowledge/search-sandbox. POST et pas GET : la question part dans le CORPS,
// pas dans l'URL (une URL finit dans les logs, l'historique du navigateur, les proxies).
export function searchSandboxRoutes(controller: ReturnType<typeof createSearchSandboxController>, limit: CostLimit) {
  const router = Router();
  router.post("/", limit(1), controller.compare); // 1 embedding par question
  return router;
}