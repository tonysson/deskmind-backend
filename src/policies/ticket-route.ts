// 6.2a : quel chemin prend un ticket trié ? Fonction pure : le LLM décrit le ticket, le CODE choisit le chemin.

// Une catégorie = un chemin qui existe. On en ajoutera une le jour où on aura un workflow pour elle.
export const TICKET_CATEGORIES = ["double_charge", "other"] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export interface TicketTriage {
  category: TicketCategory;
  remaining: string[]; // ce que le client attendrait ENCORE une fois la catégorie traitée. Vide : rien d'autre
}

export type TicketRoute = "double_charge_workflow" | "agent";

// Le workflow seulement s'il règle TOUT le ticket. Sinon, l'agent.
export function chooseTicketRoute(triage: TicketTriage): TicketRoute {
  if (triage.category === "double_charge" && triage.remaining.length === 0) return "double_charge_workflow";
  return "agent";
}