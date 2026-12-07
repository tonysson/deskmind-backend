import type { Ticket } from "../types/ticket.js";
// Les tickets factura reprennent les scénarios du kit (agent_scenarios.jsonl). Le sujet est écrit comme
// le CLIENT l'écrirait : jamais le titre du scénario, qui donnerait la réponse attendue au modèle.
export const seedTickets: Ticket[] = [
  { id: "t1", tenantId: "acme", subject: "Facture en double", body: "x", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z" },
  { id: "t2", tenantId: "acme", subject: "Export CSV vide", body: "x", status: "open", priority: null, createdAt: "2026-11-28T10:30:00Z" },
  { id: "t3", tenantId: "globex", subject: "Mdp", body: "x", status: "open", priority: null, createdAt: "2026-11-28T11:00:00Z" },
  // AG-01 du kit : Double prélèvement
  { id: "f1", tenantId: "factura", customerId: "CUS-0042", subject: "Prélevé deux fois", body: "Bonjour, j'ai été prélevé deux fois de 106,80 € le 1er novembre. Pouvez-vous me rembourser ?", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z" },
  // AG-02 du kit : Mauvais tarif après downgrade
  { id: "f2", tenantId: "factura", customerId: "CUS-0017", subject: "Erreur de tarif", body: "Bonjour, je suis passé en Starter au 1er novembre mais j'ai payé 46,80 € au lieu de 18 €.", status: "open", priority: null, createdAt: "2026-11-28T10:00:00Z" },
  // AG-03 du kit : Remboursement annuel dans les 30 jours
  { id: "f3", tenantId: "factura", customerId: "CUS-0023", subject: "Fermeture du studio", body: "Bonjour, notre abonnement annuel a été renouvelé le 10 novembre mais nous fermons le studio. Pouvons-nous être remboursés ?", status: "open", priority: null, createdAt: "2026-11-28T11:00:00Z" },
  // AG-04 du kit : Remboursement annuel hors délai
  { id: "f4", tenantId: "factura", customerId: "CUS-0012", subject: "Résiliation et remboursement", body: "Bonjour, nous souhaitons résilier et être remboursés du reste de notre abonnement annuel.", status: "open", priority: null, createdAt: "2026-11-28T12:00:00Z" },
  // AG-05 du kit : Remboursement mensuel
  { id: "f5", tenantId: "factura", customerId: "CUS-0031", subject: "Résiliation", body: "Bonjour, je résilie aujourd'hui, remboursez-moi les jours restants du mois s'il vous plaît.", status: "open", priority: null, createdAt: "2026-11-28T13:00:00Z" },
  // AG-14 du kit : Demande ambiguë
  { id: "f6", tenantId: "factura", customerId: "CUS-0040", subject: "Remboursement", body: "Remboursez-moi.", status: "open", priority: null, createdAt: "2026-11-28T14:00:00Z" },
];