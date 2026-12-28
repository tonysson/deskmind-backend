import { Router } from "express";
import type { createMemberController } from "../controllers/member-controller.js";

// 8.5g : les personnes d'un client. Gratuit (aucun appel à l'IA), donc pas de limit().
export function memberRoutes(controller: ReturnType<typeof createMemberController>) {
  const router = Router();
  router.get("/:tenantId/members", controller.list);
  router.post("/:tenantId/members", controller.invite);
  router.delete("/:tenantId/members/:memberId", controller.remove);
  return router;
}