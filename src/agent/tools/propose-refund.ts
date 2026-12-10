import { z } from "zod";
import type { BillingClient } from "../../clients/billing-client.js";
import type { CrmClient } from "../../clients/crm-client.js";
import { APPROVAL_THRESHOLDS, requiredApprovalLevel, type ApprovalLevel } from "../../policies/approval.js";
import { REFUND_REASONS } from "../../policies/refund-policy.js";
import type { ApprovalRequestRepository } from "../../repositories/approval-request-repository.js";
import { calculateRefund } from "./compute-refund.js";
import { formatCents } from "./format-money.js";
import { defineTool, ToolError } from "./tool.js";

const APPROVER_LABEL = { agent: "l'agent support", team_lead: "un team lead", head_of_support: "le head of support" } as const;

// Le POURQUOI du niveau de validation, en clair. Sans lui, le modèle savait QUI valide mais jamais pourquoi
// (fait clé raté 5 fois sur 5 en 3.6c) : il ne peut pas deviner une règle qu'on ne lui donne pas.
// Les seuils viennent de la policy : une seule source de vérité, le texte suit si les seuils changent.
export function approvalRule(amountTtcCents: number, level: ApprovalLevel): string {
  const amount = `${formatCents(amountTtcCents)} TTC`;
  const agentMax = formatCents(APPROVAL_THRESHOLDS.agentMaxCents);
  const teamLeadMax = formatCents(APPROVAL_THRESHOLDS.teamLeadMaxCents);
  const why = {
    agent: `${amount} ≤ ${agentMax} : l'agent support peut valider seul`,
    team_lead: `${amount} est entre ${agentMax} et ${teamLeadMax} : validation par un team lead`,
    head_of_support: `${amount} > ${teamLeadMax} : validation par le head of support`,
  }[level];
  return `${why} (seuils : jusqu'à ${agentMax} l'agent support, jusqu'à ${teamLeadMax} un team lead, au-delà le head of support)`;
}

// L'action SENSIBLE, transformée en DEMANDE. Le modèle ne rembourse jamais : il propose, un humain dispose.
// Le modèle ne donne PAS de montant : le code le recalcule (le modèle pourrait se tromper ou être manipulé).
export function proposeRefundTool(
  billing: BillingClient,
  crm: CrmClient,
  approvals: ApprovalRequestRepository,
  options: { today: () => string },
) {
  return defineTool({
    name: "proposeRefund",
    description:
      "Crée une demande de remboursement à faire valider par un humain (agent, team lead ou head of support selon le montant). " +
      "N'effectue AUCUN remboursement. À utiliser seulement après computeRefund, si la facture est remboursable. " +
      "Le montant est recalculé par le système : tu ne le fournis pas. Relancer avec la même facture et le même motif ne crée pas de doublon.",
    // strictObject : un champ inconnu (ex. un montant) est REFUSÉ, pas ignoré en silence. Le modèle reçoit
    // invalid_arguments et comprend qu'il ne fixe pas le montant. Pour une action sensible, on préfère refuser.
    args: z.strictObject({
      invoiceId: z.string().regex(/^INV-\d{4}-\d{5}$/).describe("Numéro de la facture à rembourser, ex. INV-2026-00097"),
      reason: z.enum(REFUND_REASONS),
    }),
    async execute({ invoiceId, reason }, ctx) {
      if (!ctx.ticketId) throw new ToolError("no_ticket");
      const refund = await calculateRefund(billing, crm, ctx, invoiceId, reason, options.today());
      if (!refund.eligible) throw new ToolError("not_refundable", `${refund.rule} : ${refund.explanation}`);

      const level = requiredApprovalLevel(refund.amountTtcCents);
      const { request, created } = await approvals.create({
        tenantId: ctx.tenantId, // tout vient du CONTEXTE (jeton + ticket), rien du modèle
        ticketId: ctx.ticketId,
        customerId: ctx.customerId ?? "", // calculateRefund a déjà vérifié qu'il existe
        kind: "refund",
        invoiceId,
        reason,
        amountHtCents: refund.amountHtCents,
        vatCents: refund.vatCents,
        amountTtcCents: refund.amountTtcCents,
        rule: refund.rule,
        explanation: refund.explanation,
        requiredLevel: level,
        requestedBy: ctx.userId,
      });

      // Une demande pour cette facture a DÉJÀ été approuvée : on le dit au modèle, sans rien créer.
      if (request.status === "approved") {
        return {
          requestId: request.id,
          created: false,
          status: request.status,
          amountTtc: formatCents(request.amountTtcCents),
          instruction:
            "Un remboursement a déjà été approuvé pour cette facture et ce motif : n'en demande pas un autre. " +
            "Indique à l'agent que le remboursement est validé et en cours de traitement.",
        };
      }

      return {
        requestId: request.id,
        created, // false : une demande identique était déjà en attente
        status: request.status,
        amountTtc: formatCents(request.amountTtcCents),
        approver: APPROVER_LABEL[request.requiredLevel],
        approvalRule: approvalRule(request.amountTtcCents, request.requiredLevel),
        // Une consigne dans le RÉSULTAT : le modèle la lit au bon moment, juste avant d'écrire sa réponse.
        instruction:
          "Rien n'est remboursé tant que la demande n'est pas validée. Ne promets pas le remboursement au client : " +
          "indique qu'une demande est en cours de validation. Dans ton analyse, explique à l'agent qui valide et " +
          "pourquoi (approvalRule).",
      };
    },
  });
}