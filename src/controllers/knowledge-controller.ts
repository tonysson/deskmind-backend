import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import { knowledgeFilterFor } from "../policies/knowledge-access.js";
import type { KnowledgeSourceService } from "../services/knowledge-source-service.js";

export interface KnowledgeControllerDeps {
  knowledgeSourceService: KnowledgeSourceService;
}

// Un id de chunk : « factura/cgv-abonnement-remboursement#4 ». Le front l'encode dans l'URL (%2F, %23).
const chunkIdParam = z.string().trim().min(1).max(300);

export function createKnowledgeController(deps: KnowledgeControllerDeps) {
  return {
    getChunk: async (req: Request<{ chunkId: string }>, res: Response) => {
      const parsed = chunkIdParam.safeParse(req.params.chunkId);
      if (!parsed.success) throw new ValidationError("identifiant de source invalide");
      // Le filtre vient du JETON (tenant, rôle) : la même policy que /ask, écrite une seule fois.
      const filter = knowledgeFilterFor(authOf(res), "all");
      res.json(await deps.knowledgeSourceService.get(parsed.data, filter));
    },
  };
}