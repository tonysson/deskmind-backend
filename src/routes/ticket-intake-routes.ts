import { Router } from "express";
import type { createTicketIntakeController } from "../controllers/ticket-intake-controller.js";

// 9.1b : POST /tickets. Gratuit (aucun appel à l'IA), donc pas de limit().
export function ticketIntakeRoutes(controller: ReturnType<typeof createTicketIntakeController>) {
  const router = Router();
  router.post("/", controller.create);
  return router;
}