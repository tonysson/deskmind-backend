import { z } from "zod";
import type { BillingClient } from "../../clients/billing-client.js";
import { formatCents } from "./format-money.js";
import { defineTool, ToolError } from "./tool.js";

// Des FILTRES, oui (le modèle choisit quoi regarder). Le client, non (il vient du contexte).
const args = z.object({
  status: z.enum(["paid", "failed"]).optional().describe("paid = payée, failed = prélèvement échoué"),
  // Une regex courte plutôt que z.iso.date() : le schéma est renvoyé au modèle À CHAQUE tour,
  // et la regex complète de z.iso.date() (années bissextiles…) coûte une centaine de tokens.
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Seulement les factures émises à partir de cette date (AAAA-MM-JJ)"),
  limit: z.number().int().min(1).max(24).default(12).describe("Nombre maximum de factures, les plus récentes d'abord"),
});

export function getInvoicesTool(billing: BillingClient) {
  return defineTool({
    name: "getInvoices",
    description:
      "Liste les factures d'abonnement que NOUS avons envoyées au client du ticket en cours (pas celles qu'il émet pour ses propres clients : elles sont invisibles ici), les plus récentes d'abord : numéro, date, période, plan, montants HT/TVA/TTC en CENTIMES, statut (paid ou failed), type de moyen de paiement. À utiliser pour une question de prélèvement, de montant, de double facturation ou de remboursement. Ne calcule rien : il renvoie les factures telles quelles.",
    args,
    async execute(input, ctx) {
      if (!ctx.customerId) throw new ToolError("no_customer_on_ticket");
      const invoices = await billing.listInvoices(ctx.tenantId, ctx.customerId, {
        limit: input.limit,
        ...(input.status ? { status: input.status } : {}),
        ...(input.since ? { since: input.since } : {}),
      });
      // Chaque montant en centimes est accompagné de son texte en euros : le modèle recopie, il ne convertit pas.
      return {
        count: invoices.length,
        invoices: invoices.map((i) => ({ ...i, amountHt: formatCents(i.amountHtCents), amountTtc: formatCents(i.amountTtcCents) })),
      };
    },
  });
}