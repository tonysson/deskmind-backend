import type { RefundReason } from "../policies/refund-policy.js";

export type ApprovalLevel = "agent" | "team_lead" | "head_of_support";
export type ApprovalStatus = "pending" | "approved" | "rejected";

// Ce que l'on crée : tout vient du serveur (jeton, ticket, calcul de refund-policy), rien du modèle.
export interface NewApprovalRequest {
  tenantId: string;
  ticketId: string;
  customerId: string;
  kind: "refund";
  invoiceId: string;
  reason: RefundReason;
  amountHtCents: number;
  vatCents: number;
  amountTtcCents: number;
  rule: string;
  explanation: string;
  requiredLevel: ApprovalLevel;
  requestedBy: string;
}

export interface ApprovalRequest extends NewApprovalRequest {
  id: string;
  status: ApprovalStatus;
  requestedAt: string; // ISO 8601
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

export interface ApprovalDecision {
  status: "approved" | "rejected";
  decidedBy: string;
  note?: string;
}