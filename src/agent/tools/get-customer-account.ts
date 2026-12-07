import { z } from "zod";
import type { CrmClient } from "../../clients/crm-client.js";
import { defineTool, ToolError } from "./tool.js";

// AUCUN argument : le client est celui du ticket, fixé par le serveur dans le contexte.
// Le modèle ne peut donc pas demander le compte d'un autre client, même si un message le lui suggère.
export function getCustomerAccountTool(crm: CrmClient) {
  return defineTool({
    name: "getCustomerAccount",
    description:
      "Lit le compte du client du ticket en cours dans le CRM : plan, cycle de facturation, nombre d'utilisateurs, statut (active, past_due, canceled), dates d'inscription et de renouvellement, version de l'application, notes. À utiliser dès que la réponse dépend de l'abonnement du client. Ne sert pas à chercher un autre client.",
    args: z.object({}),
    async execute(_args, ctx) {
      if (!ctx.customerId) throw new ToolError("no_customer_on_ticket");
      const account = await crm.getAccount(ctx.tenantId, ctx.customerId);
      if (!account) throw new ToolError("customer_not_found");
      return account;
    },
  });
}