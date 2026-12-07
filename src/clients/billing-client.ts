import { readFile } from "node:fs/promises";
import { z } from "zod";

// Le format de la facturation de Factura, validé à la lecture.
const billingRecordSchema = z.object({
  id: z.string(),
  tenant: z.string(),
  customer_id: z.string(),
  issued_at: z.iso.date(),
  period_start: z.iso.date(),
  period_end: z.iso.date(),
  plan: z.string(),
  description: z.string(),
  amount_ht_cents: z.number().int(),
  vat_cents: z.number().int(),
  amount_ttc_cents: z.number().int(),
  status: z.enum(["paid", "failed"]),
  payment_method: z.object({ type: z.enum(["card", "sepa", "transfer"]), last4: z.string() }),
  paid_at: z.iso.date().nullable(),
});

type BillingRecord = z.infer<typeof billingRecordSchema>;

// Le type DeskMind. Montants en CENTIMES (entiers) : jamais de 106.8 en float pour de l'argent.
// Le moyen de paiement : son type seulement, pas les 4 derniers chiffres.
export interface Invoice {
  id: string;
  issuedAt: string;
  periodStart: string;
  periodEnd: string;
  plan: string;
  description: string;
  amountHtCents: number;
  vatCents: number;
  amountTtcCents: number;
  status: "paid" | "failed";
  paymentMethod: "card" | "sepa" | "transfer";
  paidAt: string | null;
}

export interface InvoiceFilter {
  status?: "paid" | "failed";
  since?: string; // date ISO : factures émises à partir de ce jour
  limit: number;
}

export interface BillingClient {
  listInvoices(tenantId: string, customerId: string, filter: InvoiceFilter): Promise<Invoice[]>;
  // Une facture DE CE CLIENT : une facture d'un autre client (ou tenant) est « introuvable ».
  getInvoice(tenantId: string, customerId: string, invoiceId: string): Promise<Invoice | null>;
}

function toInvoice(r: BillingRecord): Invoice {
  return {
    id: r.id,
    issuedAt: r.issued_at,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    plan: r.plan,
    description: r.description,
    amountHtCents: r.amount_ht_cents,
    vatCents: r.vat_cents,
    amountTtcCents: r.amount_ttc_cents,
    status: r.status,
    paymentMethod: r.payment_method.type,
    paidAt: r.paid_at,
  };
}

// Simule l'API de facturation avec le fichier du kit. Même contrat qu'un vrai client HTTP.
export class JsonFileBillingClient implements BillingClient {
  private readonly records: BillingRecord[];

  constructor(records: BillingRecord[]) {
    this.records = records;
  }

  static async load(path: string): Promise<JsonFileBillingClient> {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    return new JsonFileBillingClient(z.array(billingRecordSchema).parse(raw));
  }

  async listInvoices(tenantId: string, customerId: string, filter: InvoiceFilter): Promise<Invoice[]> {
    return this.records
      .filter((r) => r.tenant === tenantId && r.customer_id === customerId)
      .filter((r) => !filter.status || r.status === filter.status)
      .filter((r) => !filter.since || r.issued_at >= filter.since) // dates ISO : l'ordre alphabétique = l'ordre chronologique
      .sort((a, b) => b.issued_at.localeCompare(a.issued_at) || b.id.localeCompare(a.id)) // les plus récentes d'abord, ordre stable
      .slice(0, filter.limit)
      .map(toInvoice);
  }

    async getInvoice(tenantId: string, customerId: string, invoiceId: string): Promise<Invoice | null> {
    const record = this.records.find((r) => r.tenant === tenantId && r.customer_id === customerId && r.id === invoiceId);
    return record ? toInvoice(record) : null;
  }
}