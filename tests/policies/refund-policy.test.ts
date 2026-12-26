import { describe, expect, it } from "vitest";
import type { Invoice } from "../../src/clients/billing-client.js";
import type { CustomerAccount } from "../../src/clients/crm-client.js";
import { computeRefund } from "../../src/policies/refund-policy.js";

const monthly = (id: string, over: Partial<Invoice> = {}): Invoice => ({
  id,
  issuedAt: "2026-11-01",
  periodStart: "2026-11-01",
  periodEnd: "2026-11-30",
  plan: "pro",
  description: "Abonnement pro mensuel",
  amountHtCents: 3900,
  vatCents: 780,
  amountTtcCents: 4680,
  status: "paid",
  paymentMethod: "card",
  paidAt: "2026-11-01",
  ...over,
});
const annual = monthly("INV-A", { periodStart: "2026-11-10", periodEnd: "2027-11-10", amountHtCents: 37440, vatCents: 7488, amountTtcCents: 44928 });
const account = (over: Partial<CustomerAccount> = {}) => ({ id: "CUS-1", plan: "pro", seats: 1, ...over }) as CustomerAccount;
const today = "2026-11-28";

describe("computeRefund (CGV article 7)", () => {
  it("double prélèvement : remboursement intégral si un doublon existe", () => {
    const a = monthly("INV-1");
    const b = monthly("INV-2", { paymentMethod: "sepa" });

    expect(computeRefund({ invoice: b, otherInvoices: [a, b], account: account(), reason: "double_charge", today })).toMatchObject({
      eligible: true,
      amountTtcCents: 4680,
      rule: "CGV 7.3",
    });
    expect(computeRefund({ invoice: b, otherInvoices: [b], account: account(), reason: "double_charge", today }).eligible).toBe(false);
  });

  it("double prélèvement : la première facture reste due, seules les suivantes sont remboursables", () => {
    // Trois paiements pour le même mois : on en garde un, on en rembourse deux.
    const otherInvoices = [monthly("INV-3"), monthly("INV-1"), monthly("INV-2")];
    const refund = (id: string) => computeRefund({ invoice: monthly(id), otherInvoices, account: account(), reason: "double_charge", today });

    expect([refund("INV-1"), refund("INV-2"), refund("INV-3")].map((r) => r.eligible)).toEqual([false, true, true]);
    expect(refund("INV-1").explanation).toContain("À rembourser : INV-3, INV-2");
  });

  it("mauvais tarif : rembourse le trop-perçu par rapport au plan du client", () => {
    // Facturé Pro (39 €) alors que le client est en Starter (15 €) : 24 € HT, 28,80 € TTC (scénario AG-02).
    const result = computeRefund({ invoice: monthly("INV-1"), otherInvoices: [], account: account({ plan: "starter" }), reason: "wrong_price", today });

    expect(result).toMatchObject({ eligible: true, amountHtCents: 2400, vatCents: 480, amountTtcCents: 2880 });
  });

  it("mauvais tarif : tient compte des utilisateurs supplémentaires", () => {
    // Pro avec 7 utilisateurs = 39 € + 2 × 6 € = 51 € : la facture de 51 € est juste.
    const invoice = monthly("INV-1", { amountHtCents: 5100, vatCents: 1020, amountTtcCents: 6120 });

    expect(computeRefund({ invoice, otherInvoices: [], account: account({ seats: 7 }), reason: "wrong_price", today }).eligible).toBe(false);
  });

  it("annuel sous 30 jours : prorata des mois non entamés (scénario AG-03)", () => {
    const result = computeRefund({ invoice: annual, otherInvoices: [], account: account(), reason: "annual_prorata", today });

    // 11 mois sur 12 : 374,40 × 11 / 12 = 343,20 € HT = 411,84 € TTC
    expect(result).toMatchObject({ eligible: true, amountHtCents: 34320, vatCents: 6864, amountTtcCents: 41184, rule: "CGV 7.2" });
  });

  it("annuel après 30 jours, ou mensuel : pas de remboursement", () => {
    expect(computeRefund({ invoice: annual, otherInvoices: [], account: account(), reason: "annual_prorata", today: "2026-12-11" })).toMatchObject({
      eligible: false,
      rule: "CGV 7.2",
    });
    expect(computeRefund({ invoice: monthly("INV-1"), otherInvoices: [], account: account(), reason: "annual_prorata", today })).toMatchObject({
      eligible: false,
      rule: "CGV 7.1",
    });
  });

  it("à J+30 exactement, c'est encore dans le délai", () => {
    expect(computeRefund({ invoice: annual, otherInvoices: [], account: account(), reason: "annual_prorata", today: "2026-12-10" }).eligible).toBe(true);
  });

  it("une facture impayée n'est jamais remboursable", () => {
    const failed = monthly("INV-1", { status: "failed", paidAt: null });

    expect(computeRefund({ invoice: failed, otherInvoices: [failed, failed], account: account(), reason: "double_charge", today }).eligible).toBe(false);
  });

  it("plan sur devis (Enterprise) : pas de calcul automatique", () => {
    const result = computeRefund({ invoice: monthly("INV-1"), otherInvoices: [], account: account({ plan: "enterprise" }), reason: "wrong_price", today });

    expect(result).toMatchObject({ eligible: false, rule: "hors calcul automatique" });
  });
});