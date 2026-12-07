import { Router } from "express";
import type { createAgentController } from "../controllers/agent-controller.js";
import type { createTicketController } from "../controllers/ticket-controller.js";

export function ticketRoutes(
  controller: ReturnType<typeof createTicketController>,
  agent: ReturnType<typeof createAgentController>,
) {
  const router = Router();
  router.get("/", controller.list);
  router.get("/:id", controller.get);
  router.post("/:id/summary", controller.summary);
  router.post("/:id/summary/stream", controller.summaryStream);
  router.post("/:id/assist", agent.assist);
  return router;
}