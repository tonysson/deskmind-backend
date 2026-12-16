import { Router } from "express";
import type { createKnowledgeController } from "../controllers/knowledge-controller.js";

export function knowledgeRoutes(controller: ReturnType<typeof createKnowledgeController>) {
  const router = Router();
  router.get("/chunks/:chunkId", controller.getChunk); // lecture seule, sans LLM : pas de points de débit
  return router;
}