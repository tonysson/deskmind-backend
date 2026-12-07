export type TicketStatus = "open" | "triaged" | "closed";
export type TicketPriority = "low" | "medium" | "high" | "urgent";
export interface Ticket {
  id: string;
  tenantId: string;
  customerId?: string; // le client qui a écrit (absent pour un prospect sans compte). Fixé par le SERVEUR, jamais par le modèle
  subject: string;
  body: string;
  status: TicketStatus;
  priority: TicketPriority | null;
  createdAt: string;
}