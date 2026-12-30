import { Router } from "express";
import type { createAgentController } from "../controllers/agent-controller.js";
import type { createTicketController } from "../controllers/ticket-controller.js";
import type { CostLimit } from "../middlewares/rate-limit.js";

export function ticketRoutes(
  controller: ReturnType<typeof createTicketController>,
  agent: ReturnType<typeof createAgentController>,
  limit: CostLimit,
) {
  const router = Router();
  router.get("/", controller.list);
  router.get("/:id", controller.get);
  router.post("/:id/close", controller.close); // 9.1c : aucun appel à l'IA, donc pas de limite
  // Les lectures ne coûtent rien : pas de limite. Chaque appel LLM, lui, consomme des points.
  router.post("/:id/summary", limit(1), controller.summary);
  router.post("/:id/summary/stream", limit(1), controller.summaryStream);
  router.post("/:id/assist", limit(5), agent.assist); // jusqu'à 6 tours de LLM + des embeddings
  router.get("/answers/quality", agent.weeklyQuality); // 9.5c
  router.get("/answers/flagged", agent.flaggedAnswers); // 9.5c-3
  router.get("/:id/answers/latest", agent.latestAnswer); // 9.5b-5
  router.put("/:id/answers/:answerId/rating", agent.rate); // 9.5b : aucun appel à l'IA, donc pas de limite
  return router;
}