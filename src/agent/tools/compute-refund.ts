import { z } from "zod";
import type { BillingClient } from "../../clients/billing-client.js";
import type { CrmClient } from "../../clients/crm-client.js";
import { computeRefund, REFUND_REASONS, type RefundComputation, type RefundReason } from "../../policies/refund-policy.js";
import { formatCents } from "./format-money.js";
import { defineTool, ToolError, type ToolContext } from "./tool.js";

// Charge les données DU CLIENT DU TICKET et applique la policy. Partagé par computeRefund et proposeRefund :
// les deux outils calculent exactement de la même façon.
export async function calculateRefund(
  billing: BillingClient,
  crm: CrmClient,
  ctx: ToolContext,
  invoiceId: string,
  reason: RefundReason,
  today: string,
): Promise<RefundComputation> {
  if (!ctx.customerId) throw new ToolError("no_customer_on_ticket");
  const [invoice, account, otherInvoices] = await Promise.all([
    billing.getInvoice(ctx.tenantId, ctx.customerId, invoiceId),
    crm.getAccount(ctx.tenantId, ctx.customerId),
    billing.listInvoices(ctx.tenantId, ctx.customerId, { limit: 24 }),
  ]);
  if (!invoice) throw new ToolError("invoice_not_found"); // y compris la facture d'un AUTRE client
  if (!account) throw new ToolError("customer_not_found");
  return computeRefund({ invoice, otherInvoices, account, reason, today });
}

// L'outil est un ADAPTATEUR : il va chercher les données (du client du ticket) et appelle la policy.
// Le modèle choisit QUELLE facture et QUEL motif. Le code décide SI c'est remboursable et COMBIEN.
export function computeRefundTool(billing: BillingClient, crm: CrmClient, options: { today: () => string }) {
  return defineTool({
    name: "computeRefund",
    description:
      "Calcule, selon les CGV, si une facture du client du ticket est remboursable et le montant exact en centimes (HT, TVA, TTC). Motifs : double_charge (doublon d'une autre facture), wrong_price (tarif supérieur au prix du plan du client), annual_prorata (annuel résilié dans les 30 jours). À utiliser AVANT d'annoncer tout montant de remboursement : ne calcule jamais toi-même. Ne déclenche aucun remboursement.",
    args: z.object({
      invoiceId: z.string().regex(/^INV-\d{4}-\d{5}$/).describe("Numéro de la facture à rembourser, ex. INV-2026-00097"),
      reason: z.enum(REFUND_REASONS),
    }),
    async execute({ invoiceId, reason }, ctx) {
      const result = await calculateRefund(billing, crm, ctx, invoiceId, reason, options.today());
      return result.eligible
        ? { ...result, amountHt: formatCents(result.amountHtCents), amountTtc: formatCents(result.amountTtcCents) }
        : result;
    },
  });
}