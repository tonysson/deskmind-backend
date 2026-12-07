import { Router } from "express";
import type { createAskController } from "../controllers/ask-controller.js";

export function askRoutes(controller: ReturnType<typeof createAskController>) {
  const router = Router();
  router.post("/", controller.ask);
  return router;
}