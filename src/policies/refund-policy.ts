import type { Invoice } from "../clients/billing-client.js";
import type { CustomerAccount } from "../clients/crm-client.js";

// Les règles de remboursement des CGV (article 7), en CODE et en CENTIMES.
// Fonction pure : mêmes entrées → même résultat. Pas de LLM, pas de réseau, testable exhaustivement.

export const REFUND_REASONS = ["double_charge", "wrong_price", "annual_prorata"] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export type RefundComputation =
  | {
      eligible: true;
      invoiceId: string;
      reason: RefundReason;
      amountHtCents: number;
      vatCents: number;
      amountTtcCents: number;
      rule: string; // l'article appliqué, pour que le modèle (et l'humain) puisse le citer
      explanation: string;
    }
  | { eligible: false; invoiceId: string; reason: RefundReason; rule: string; explanation: string };

// Le catalogue des prix HT mensuels (page « Plans et tarifs »). En production, il viendrait du système
// de facturation, avec l'historique des prix. Enterprise : sur devis, donc pas de calcul automatique.
interface PlanPrice {
  monthlyHtCents: number;
  includedSeats: number;
  extraSeatHtCents: number | null; // null : impossible d'ajouter un utilisateur
}
const FACTURA_PRICES: Record<string, PlanPrice> = {
  starter: { monthlyHtCents: 1500, includedSeats: 1, extraSeatHtCents: null },
  pro: { monthlyHtCents: 3900, includedSeats: 5, extraSeatHtCents: 600 },
  business: { monthlyHtCents: 8900, includedSeats: 20, extraSeatHtCents: 400 },
};
const ANNUAL_FACTOR = 12 * 0.8; // annuel = 12 mois avec 20 % de remise
const ANNUAL_REFUND_WINDOW_DAYS = 30; // CGV 7.2

export interface RefundInput {
  invoice: Invoice; // la facture à rembourser
  otherInvoices: Invoice[]; // les autres factures du client (pour détecter un doublon)
  account: CustomerAccount;
  reason: RefundReason;
  today: string; // AAAA-MM-JJ
}

export function computeRefund(input: RefundInput): RefundComputation {
  const { invoice, reason } = input;
  const refuse = (rule: string, explanation: string): RefundComputation => ({ eligible: false, invoiceId: invoice.id, reason, rule, explanation });

  if (invoice.status !== "paid") return refuse("rien à rembourser", "Cette facture n'a pas été payée.");

  switch (reason) {
    case "double_charge":
      return doubleCharge(input, refuse);
    case "wrong_price":
      return wrongPrice(input, refuse);
    case "annual_prorata":
      return annualProrata(input, refuse);
  }
}

type Refuse = (rule: string, explanation: string) => RefundComputation;

function eligible(invoice: Invoice, reason: RefundReason, amountHtCents: number, rule: string, explanation: string): RefundComputation {
  // La TVA suit le taux de la facture d'origine, arrondie au centime.
  const vatCents = Math.round((amountHtCents * invoice.vatCents) / invoice.amountHtCents);
  return { eligible: true, invoiceId: invoice.id, reason, amountHtCents, vatCents, amountTtcCents: amountHtCents + vatCents, rule, explanation };
}

// CGV 7.3 : un doublon = une AUTRE facture payée, même période, même montant. Remboursement intégral.
// Dans le groupe, la PREMIÈRE facture émise est la vraie : elle reste due. Seules les suivantes sont remboursables.
// Sans cette règle, chacune est le doublon de l'autre, et deux demandes approuvées rembourseraient tout.
function doubleCharge({ invoice, otherInvoices }: RefundInput, refuse: Refuse): RefundComputation {
  const same = otherInvoices.filter(
    (o) =>
      o.id !== invoice.id &&
      o.status === "paid" &&
      o.periodStart === invoice.periodStart &&
      o.periodEnd === invoice.periodEnd &&
      o.amountTtcCents === invoice.amountTtcCents,
  );
  if (same.length === 0) return refuse("CGV 7.3", "Aucune autre facture payée pour la même période et le même montant : pas de doublon constaté.");

  const original = same.find((o) => issuedBefore(o, invoice));
  if (!original) {
    const duplicates = same.map((o) => o.id).join(", ");
    return refuse("CGV 7.3", `${invoice.id} est la facture d'origine, elle reste due. À rembourser : ${duplicates}.`);
  }
  return eligible(invoice, "double_charge", invoice.amountHtCents, "CGV 7.3", `Doublon de ${original.id} : remboursement intégral sous 10 jours ouvrés.`);
}

// Date d'émission, puis numéro : deux factures du même jour ont toujours le même ordre.
function issuedBefore(a: Invoice, b: Invoice): boolean {
  return a.issuedAt === b.issuedAt ? a.id < b.id : a.issuedAt < b.issuedAt;
}

// CGV 7.3 : mauvais tarif = trop-perçu entre le montant facturé et le prix catalogue du plan du client.
function wrongPrice({ invoice, account }: RefundInput, refuse: Refuse): RefundComputation {
  const price = FACTURA_PRICES[account.plan];
  if (!price) return refuse("hors calcul automatique", `Plan ${account.plan} sur devis : le trop-perçu doit être vérifié par un humain.`);
  const extraSeats = Math.max(0, account.seats - price.includedSeats);
  const monthly = price.monthlyHtCents + extraSeats * (price.extraSeatHtCents ?? 0);
  const expectedHt = isAnnual(invoice) ? Math.round(monthly * ANNUAL_FACTOR) : monthly;
  const overchargeHt = invoice.amountHtCents - expectedHt;
  if (overchargeHt <= 0) return refuse("CGV 7.3", `Montant facturé conforme au plan ${account.plan} : aucun trop-perçu.`);
  return eligible(invoice, "wrong_price", overchargeHt, "CGV 7.3", `Facturé ${invoice.amountHtCents} au lieu de ${expectedHt} centimes HT (plan ${account.plan}).`);
}

// CGV 7.1 / 7.2 : mensuel jamais ; annuel au prorata des mois NON ENTAMÉS, si demandé sous 30 jours.
function annualProrata({ invoice, today }: RefundInput, refuse: Refuse): RefundComputation {
  if (!isAnnual(invoice)) return refuse("CGV 7.1", "Abonnement mensuel : aucun remboursement, même au prorata.");
  const days = daysBetween(invoice.periodStart, today);
  if (days > ANNUAL_REFUND_WINDOW_DAYS) {
    return refuse("CGV 7.2", `Demande ${days} jours après le renouvellement (limite : ${ANNUAL_REFUND_WINDOW_DAYS} jours).`);
  }
  const started = monthsStarted(invoice.periodStart, today);
  const remaining = 12 - started;
  const amountHt = Math.round((invoice.amountHtCents * remaining) / 12);
  return eligible(invoice, "annual_prorata", amountHt, "CGV 7.2", `${remaining} mois non entamés sur 12 (demande à J+${days}).`);
}

function isAnnual(invoice: Invoice): boolean {
  return daysBetween(invoice.periodStart, invoice.periodEnd) > 31;
}

function toUtc(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to).getTime() - toUtc(from).getTime()) / 86_400_000);
}

// Un mois est « entamé » dès que son premier jour est atteint : période du 10/11, le 28/11 → 1 mois entamé.
function monthsStarted(periodStart: string, today: string): number {
  const start = toUtc(periodStart);
  const now = toUtc(today);
  let started = 0;
  for (let k = 0; k < 12; k++) {
    const monthStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k, start.getUTCDate()));
    if (monthStart <= now) started++;
  }
  return started;
}