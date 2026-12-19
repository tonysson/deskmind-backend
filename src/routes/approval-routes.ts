import { Router } from "express";
import type { createApprovalController } from "../controllers/approval-controller.js";

export function approvalRoutes(controller: ReturnType<typeof createApprovalController>) {
  const router = Router();
  router.get("/", controller.list); // ?status=pending&ticketId=f1&limit=10&after=… (5.2d-2 : paginé)
  router.get("/:id", controller.get);
  router.post("/:id/approve", controller.approve); // corps : { note? }
  router.post("/:id/reject", controller.reject); // corps : { note } obligatoire
  return router;
}