import type { Request, Response } from "express";
import { authOf } from "../middlewares/authenticate.js";
import type { TenantOverviewService } from "../services/tenant-overview-service.js";

export function createOperatorController(deps: { tenantOverviewService: TenantOverviewService }) {
  return {
    tenants: async (_req: Request, res: Response) => {
      res.json(await deps.tenantOverviewService.currentMonth(authOf(res)));
    },
  };
}