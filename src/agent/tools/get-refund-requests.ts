import { z } from "zod";
import type { ApprovalRequestRepository } from "../../repositories/approval-request-repository.js";
import { formatCents } from "./format-money.js";
import { defineTool, ToolError } from "./tool.js";

const LIMIT = 10; // les plus récentes suffisent pour répondre à un ticket

const STATUS_LABEL = {
  pending: "en attente de validation : rien n'est encore accordé",
  approved: "approuvée par un humain",
  rejected: "refusée par un humain",
} as const;

// 9.2d : ce que l'écran « Validations » sait, l'agent le sait aussi. En lecture seule.
// Sans cet outil, il répondait « aucune demande » sans avoir pu regarder.
export function getRefundRequestsTool(approvals: Pick<ApprovalRequestRepository, "listForCustomer">) {
  return defineTool({
    name: "getRefundRequests",
    description:
      "Liste les demandes de remboursement déjà faites pour le client du ticket en cours, les plus récentes d'abord, avec leur statut. " +
      "À utiliser dès que le client parle d'un remboursement demandé, accordé ou attendu, et TOUJOURS avant d'écrire qu'aucune demande n'existe. " +
      "Ne crée rien. Ne dit pas si l'argent est arrivé sur le compte du client.",
    args: z.object({}), // rien à choisir : le client vient du ticket
    async execute(_args, ctx) {
      if (!ctx.customerId) throw new ToolError("no_customer_on_ticket");
      const requests = await approvals.listForCustomer(ctx.tenantId, ctx.customerId, LIMIT);
      return {
        count: requests.length,
        requests: requests.map((r) => ({
          invoiceId: r.invoiceId,
          reason: r.reason,
          amountTtc: formatCents(r.amountTtcCents),
          status: r.status,
          meaning: STATUS_LABEL[r.status],
          ticketId: r.ticketId,
          requestedAt: r.requestedAt.slice(0, 10),
          decidedAt: r.decidedAt?.slice(0, 10) ?? null,
        })),
      };
    },
  });
}