import type { Request, Response } from "express";
import { authOf } from "../middlewares/authenticate.js";
import type { AiUsageService } from "../services/ai-usage-service.js";

export function createAiUsageController(deps: { aiUsageService: Pick<AiUsageService, "currentMonth"> }) {
  return {
    currentMonth: async (_req: Request, res: Response) => {
      res.json(await deps.aiUsageService.currentMonth(authOf(res)));
    },
  };
}