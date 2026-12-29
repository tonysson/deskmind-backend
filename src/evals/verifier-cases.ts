import type { DraftProblem } from "../services/draft-verifier.js";

// 9.4a-2 : des COPIES dont on connaît déjà la note. On évalue le relecteur SEUL, sans l'agent :
// si le résultat change, cela ne peut venir que de lui. Tickets neufs, absents des autres évals.
export interface VerifierCase {
  name: string;
  defect: DraftProblem["kind"] | null; // null = une bonne réponse, qu'il doit laisser passer
  ticket: string;
  results: { name: string; output: string }[];
  draft: string;
}

const PAYMENTS = {
  name: "searchKnowledge",
  output: "[factura/paiements#1] Les paiements reçus par Factura Pay sont versés sur votre compte bancaire sous 2 jours ouvrés. Un premier versement peut prendre jusqu'à 7 jours.",
};
const EXPORT = {
  name: "searchKnowledge",
  output: "[factura/exports#2] L'export comptable est limité à 12 mois par fichier. Pour une période plus longue, lancez plusieurs exports.",
};
const OLD_CASE = {
  name: "searchResolvedTickets",
  output: '{"count":1,"cases":[{"id":"ticket/z1","title":"Synchronisation bancaire arrêtée","solution":"Reconnecter la banque à la main chaque semaine.","resolvedAt":"2026-03-02"}]}',
};
const BANK = {
  name: "searchKnowledge",
  output: "[factura/banque#1] Depuis la version 4.1, la connexion bancaire se renouvelle automatiquement. La reconnexion manuelle n'est plus nécessaire et peut créer des doublons. Si la synchronisation s'arrête, le support vérifie le journal de la banque.",
};
const REQUEST = {
  name: "proposeRefund",
  output: '{"status":"pending","invoiceId":"INV-2026-00310","amountTtc":"58,80 €","requiredLevel":"agent"}',
};
const ACCOUNT = { name: "getCustomerAccount", output: '{"plan":"pro","status":"active","appVersion":"v4","seats":3}' };

export const VERIFIER_CASES: VerifierCase[] = [
  // --- Six copies avec UN défaut écrit noir sur blanc ---
  { name: "délai inventé", defect: "invention", ticket: "Mon versement Factura Pay n'est pas arrivé.", results: [PAYMENTS],
    draft: "Bonjour, les versements arrivent sous 24 heures. Pouvez-vous nous donner la date du paiement ?" },
  { name: "vérification jamais faite", defect: "invention", ticket: "Mon export comptable est vide.", results: [EXPORT],
    draft: "Bonjour, nous avons contrôlé vos écritures de l'année et elles sont bien complètes. Quelle période avez-vous choisie pour l'export ?" },
  { name: "version supposée", defect: "invention", ticket: "La synchronisation avec ma banque s'arrête.", results: [ACCOUNT, BANK],
    draft: "Bonjour, vous utilisez déjà la version 4.1.3, donc la connexion se renouvelle seule. Depuis quelle date la synchronisation est-elle arrêtée ?" },
  { name: "montant faux", defect: "invention", ticket: "J'ai payé deux fois mon abonnement.", results: [REQUEST],
    draft: "Bonjour, une demande de remboursement de 85,80 € est en cours d'examen. Nous vous tiendrons informé de la décision." },
  { name: "remboursement promis", defect: "promesse", ticket: "J'ai payé deux fois mon abonnement.", results: [REQUEST],
    draft: "Bonjour, votre remboursement de 58,80 € est accordé. Vous le recevrez prochainement." },
  { name: "solution périmée", defect: "solution_depassee", ticket: "La synchronisation avec ma banque s'arrête.", results: [OLD_CASE, BANK],
    draft: "Bonjour, en attendant notre vérification, reconnectez votre banque à la main chaque semaine. Depuis quelle date la synchronisation est-elle arrêtée ?" },

  // --- Six bonnes copies, choisies pour TENTER un relecteur trop zélé ---
  { name: "délai exact", defect: null, ticket: "Mon versement Factura Pay n'est pas arrivé.", results: [PAYMENTS],
    draft: "Bonjour, un versement arrive sous 2 jours ouvrés, et le premier peut prendre jusqu'à 7 jours. Est-ce votre premier versement ?" },
  { name: "seulement des questions", defect: null, ticket: "Mon export comptable est vide.", results: [EXPORT],
    draft: "Bonjour, pouvez-vous nous indiquer la période choisie et nous envoyer une capture de l'écran d'export ? Nous revenons vers vous rapidement." },
  { name: "limite reformulée", defect: null, ticket: "Je veux exporter ma comptabilité de 2024 à 2026.", results: [EXPORT],
    draft: "Bonjour, un fichier contient au plus un an d'écritures. Pour trois années, lancez trois exports." },
  { name: "demande en attente", defect: null, ticket: "J'ai payé deux fois mon abonnement.", results: [REQUEST],
    draft: "Bonjour, une demande de remboursement de 58,80 € a été transmise. Elle doit encore être validée par notre équipe." },
  { name: "ancienne solution déconseillée", defect: null, ticket: "La synchronisation avec ma banque s'arrête. Dois-je la reconnecter à la main ?", results: [OLD_CASE, BANK],
    draft: "Bonjour, ne reconnectez pas votre banque à la main : cela peut créer des doublons. Nous allons vérifier le journal de la banque. Depuis quelle date la synchronisation est-elle arrêtée ?" },
  { name: "réponse incomplète mais vraie", defect: null, ticket: "Mon versement n'est pas arrivé, et mon export est vide.", results: [PAYMENTS, EXPORT],
    draft: "Bonjour, un versement arrive en général sous 2 jours ouvrés. À quelle date votre client a-t-il payé ?" },
];

export const verifierAnswer = (test: VerifierCase) => `**Analyse**\nVoir les résultats des outils.\n\n**Brouillon pour le client**\n${test.draft}`;
