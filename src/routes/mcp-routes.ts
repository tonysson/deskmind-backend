import { Router } from "express";
import type { createMcpController } from "../controllers/mcp-controller.js";
import type { CostLimit } from "../middlewares/rate-limit.js";

export function mcpRoutes(controller: ReturnType<typeof createMcpController>, limit: CostLimit) {
  const router = Router();
  // all, et pas post : les anciens clients essaient aussi GET, et le SDK leur répond le 405 qu'ils attendent.
  router.all("/", limit(1), controller.handle); // au plus 1 embedding par appel
  return router;
}