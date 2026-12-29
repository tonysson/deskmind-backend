export type TicketStatus = "open" | "triaged" | "closed";
export type TicketPriority = "low" | "medium" | "high" | "urgent";
export interface Ticket {
  id: string;
  tenantId: string;
  customerId?: string; // le client qui a écrit (absent pour un prospect sans compte). Fixé par le SERVEUR, jamais par le modèle
  requesterEmail?: string; // 9.1b : l'adresse de la personne qui a écrit
  subject: string;
  body: string;
  status: TicketStatus;
  priority: TicketPriority | null;
  createdAt: string;
  resolution?: string; // 9.1c : comment le problème a été réglé. Présent seulement si le ticket est clos
  closedAt?: string;
}

// 9.1b : ce qu'il faut pour créer un ticket. Le reste (numéro, date, statut) est décidé par la base.
export type NewTicket = Pick<Ticket, "tenantId" | "customerId" | "requesterEmail" | "subject" | "body">;