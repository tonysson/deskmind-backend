// 9.3a : des tickets déjà résolus, pour essayer la mémoire. Plusieurs solutions ne sont dans AUCUN document (k1, k3, k5, k9) :
// c'est ce que la mémoire apporte en plus de la base de connaissances.
export interface ClosedTicket {
  id: string;
  tenantId: string;
  customerId?: string;
  subject: string;
  body: string;
  resolution: string;
  closedAt: string;
}

export const closedTickets: ClosedTicket[] = [
  { id: "k1", tenantId: "factura", customerId: "CUS-0014", closedAt: "2026-11-12T15:00:00Z",
    subject: "Un client ne reçoit rien", body: "Bonjour, un de nos clients dit ne plus recevoir nos factures depuis lundi. L'historique indique pourtant « envoyé ». Son adresse est bonne et il a regardé ses spams.",
    resolution: "Le filtre antispam de l'entreprise destinataire mettait nos emails en quarantaine avant la boîte de réception. Son service informatique a autorisé le domaine d'envoi, puis nous avons renvoyé les factures." },
  // Une solution PÉRIMÉE, exprès : depuis la version 4.2.1, le logo est redimensionné automatiquement.
  { id: "k2", tenantId: "factura", customerId: "CUS-0020", closedAt: "2026-04-08T10:00:00Z",
    subject: "PDF impossible à télécharger", body: "Quand je clique sur Exporter en PDF, ça tourne longtemps puis j'ai le message PDF_RENDER_TIMEOUT. Notre logo est une grande image.",
    resolution: "Le logo pesait 6 Mo. Le client l'a réduit à moins de 2 Mo et l'export fonctionne de nouveau." },
  { id: "k3", tenantId: "factura", customerId: "CUS-0032", closedAt: "2026-11-19T09:30:00Z",
    subject: "Export PDF bloqué sur une seule facture", body: "Une facture refuse de sortir en PDF (PDF_RENDER_TIMEOUT), alors que toutes les autres marchent. Le logo est petit et il n'y a que 4 lignes.",
    resolution: "Une image avait été collée dans le champ « Notes » de cette facture. Un avoir total puis une nouvelle facture sans image ont réglé le problème." },
  { id: "k4", tenantId: "factura", customerId: "CUS-0011", closedAt: "2026-10-06T14:00:00Z",
    subject: "Fichier clients refusé", body: "J'essaie d'importer ma liste de contacts depuis Excel et Factura répond « Encodage non reconnu ».",
    resolution: "Le fichier était enregistré en Windows-1252. Dans Excel : Enregistrer sous, puis « CSV UTF-8 (délimité par des virgules) ». L'import est passé." },
  { id: "k5", tenantId: "factura", customerId: "CUS-0037", closedAt: "2026-11-03T08:45:00Z",
    subject: "Plus personne ne peut se connecter", body: "Depuis ce matin, toute l'équipe voit « Invalid SAML response » en passant par notre connexion d'entreprise Microsoft.",
    resolution: "Microsoft Entra avait renouvelé son certificat pendant la nuit. L'Owner s'est connecté avec son accès de secours et a importé les nouvelles métadonnées XML. Conseil donné : noter la date d'expiration du prochain certificat." },
  { id: "k6", tenantId: "factura", customerId: "CUS-0019", closedAt: "2026-09-22T16:20:00Z",
    subject: "Notifications reçues plusieurs fois", body: "Notre serveur reçoit cinq fois le même événement invoice.paid et nous enregistrons le paiement en double.",
    resolution: "Leur serveur répondait après 12 secondes, donc Factura renvoyait l'événement. Ils répondent maintenant 200 tout de suite, traitent ensuite, et ignorent un event.id déjà vu." },
  { id: "k7", tenantId: "factura", customerId: "CUS-0035", closedAt: "2026-10-15T11:10:00Z",
    subject: "Montants cent fois trop petits", body: "Depuis notre passage à la nouvelle API, une facture de 1 250 € apparaît à 12,50 €.",
    resolution: "L'API v4 attend des montants entiers en centimes. Leur code envoyait encore des euros. Corrigé de leur côté, factures erronées annulées par des avoirs." },
  { id: "k8", tenantId: "factura", customerId: "CUS-0030", closedAt: "2026-11-21T13:00:00Z",
    subject: "Argent des paiements en ligne non reçu", body: "Mes clients ont payé par carte il y a trois jours et rien n'est arrivé sur mon compte. Je viens de changer de banque.",
    resolution: "Le changement d'IBAN bloque les virements pendant 72 heures, par sécurité. Le virement est parti à la fin du délai, sans autre action." },
  { id: "k9", tenantId: "factura", customerId: "CUS-0022", closedAt: "2026-10-28T10:30:00Z",
    subject: "Deux prélèvements ce mois-ci", body: "Je vois deux paiements Factura sur mon relevé bancaire ce mois-ci, pour deux montants différents.",
    resolution: "Ce n'était pas un double prélèvement : son associé avait ouvert un deuxième compte Factura avec une autre adresse email. Le client a résilié le compte inutile. Aucun remboursement dû." },
  { id: "k10", tenantId: "factura", customerId: "CUS-0038", closedAt: "2026-11-17T09:00:00Z",
    subject: "Client relancé alors qu'il a payé", body: "Mon client est furieux : il a reçu une mise en demeure pour une facture réglée par virement la semaine dernière.",
    resolution: "Un virement reçu hors Factura Pay n'est pas détecté. Il faut marquer la facture comme payée à la main, ce qui arrête les relances." },
  { id: "k11", tenantId: "factura", customerId: "CUS-0005", closedAt: "2026-09-10T17:00:00Z",
    subject: "Nouveau téléphone, je suis bloqué", body: "J'ai changé de téléphone et je n'ai plus l'application qui donne les codes. Je suis le seul à gérer le compte.",
    resolution: "Seul Owner et aucun code de secours : vérification d'identité demandée (pièce d'identité et Kbis). Double authentification réinitialisée au bout de 2 jours ouvrés." },
  { id: "k12", tenantId: "factura", customerId: "CUS-0002", closedAt: "2026-08-27T12:00:00Z",
    subject: "Changer le début des numéros de facture", body: "Je voudrais remplacer le F- par IMP- sur mes factures, mais le champ est grisé.",
    resolution: "Le préfixe ne se change qu'avant la première facture de l'année. Le client le modifiera en janvier." },
  // Une AUTRE entreprise, avec un problème presque identique à k2 : elle ne doit jamais apparaître chez Factura.
  { id: "s1", tenantId: "stocky", closedAt: "2026-11-20T10:00:00Z",
    subject: "PDF impossible à télécharger", body: "L'export en PDF de mon inventaire tourne longtemps puis affiche une erreur.",
    resolution: "Solution interne de Stocky : l'inventaire a été exporté entrepôt par entrepôt." },
];