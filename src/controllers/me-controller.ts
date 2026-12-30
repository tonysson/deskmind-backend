import type { Request, Response } from "express";
import { authOf } from "../middlewares/authenticate.js";
import { canViewAgentQuality } from "../policies/agent-quality.js";
import { canViewAiUsage } from "../policies/ai-usage.js";
import { canManageKnowledge } from "../policies/knowledge-admin.js";
import { canViewTenants } from "../policies/operator.js";
import type { TenantRepository } from "../repositories/tenant-repository.js";

// 5.2a : « qui suis-je, et qu'est-ce que j'ai le droit de faire ? », vu par le SERVEUR.
// Le front s'en sert pour afficher ou cacher un onglet. Ce n'est PAS une protection :
// chaque route revérifie le rôle. C'est la même idée que canDecide (3.5) et canPublish (5.1d-2).
export function createMeController(deps: { tenants?: TenantRepository }) {
  return {
    get: async (_req: Request, res: Response) => {
      const auth = authOf(res);
      res.json({
        userId: auth.userId,
        tenantId: auth.tenantId,
        tenantName: (await deps.tenants?.nameOf(auth.tenantId)) ?? auth.tenantId, // 8.3a : le nom à afficher
        role: auth.role,
        permissions: {
          manageKnowledge: canManageKnowledge(auth), // l'onglet « Base de connaissances »
          viewAiUsage: canViewAiUsage(auth), // 7.6 : l'onglet « Consommation »
          viewAgentQuality: canViewAgentQuality(auth), // 9.5c : l'onglet « Qualité »
          viewTenants: canViewTenants(auth), // 8.3b : l'écran « Clients » de l'équipe DeskMind
        },
      });
    },
  };
}