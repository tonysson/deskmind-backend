import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import { knowledgeFilterFor } from "../policies/knowledge-access.js";
import type { SearchSandboxService } from "../services/search-sandbox-service.js";

export interface SearchSandboxControllerDeps {
  searchSandboxService: SearchSandboxService;
}

// 5.4c-1 : { "query": "…", "scope": "all" | "public" }. scope = « voir comme un agent / comme un client ».
// La même policy que /ask : la requête peut RESTREINDRE l'audience, jamais l'élargir.
const sandboxBody = z.object({
  query: z.string().trim().min(1).max(500),
  scope: z.enum(["all", "public"]).default("all"),
});

export function createSearchSandboxController(deps: SearchSandboxControllerDeps) {
  return {
    compare: async (req: Request, res: Response) => {
      const parsed = sandboxBody.safeParse(req.body);
      if (!parsed.success) throw new ValidationError("question invalide (1 à 500 caractères)");
      const auth = authOf(res);
      const filter = knowledgeFilterFor(auth, parsed.data.scope);
      res.json(await deps.searchSandboxService.compare(auth, parsed.data.query, filter));
    },
  };
}