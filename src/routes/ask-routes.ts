import { Router } from "express";
import type { createAskController } from "../controllers/ask-controller.js";
import type { CostLimit } from "../middlewares/rate-limit.js";

export function askRoutes(controller: ReturnType<typeof createAskController>, limit: CostLimit) {
  const router = Router();
  router.post("/", limit(1), controller.ask); // 1 embedding + 1 appel LLM
  return router;
}