import { MEMORY_CASES, type MemoryCase } from "./memory-cases.js";

// 9.4b : quatre tickets NEUFS, avec DEUX problèmes chacun. On a réglé le chercheur en lisant les cas 2, 5 et 7 :
// il lui faut aussi des tickets qu'il n'a jamais vus. Et deux problèmes, c'est là qu'on oublie le plus facilement une piste.
const both = (a: RegExp, b: RegExp) => new RegExp(`(?=[\\s\\S]*(?:${a.source}))(?=[\\s\\S]*(?:${b.source}))`, "i");

export const TWO_PROBLEMS: MemoryCase[] = [
  { name: "pdf + relances", kind: "utile", customerId: "CUS-0014", subject: "Deux soucis",
    body: "Une seule facture refuse de sortir en PDF (PDF_RENDER_TIMEOUT), avec 5 lignes et un petit logo. Et depuis lundi, nos clients reçoivent chaque relance deux fois, alors que nous n'avons rien changé dans Factura.",
    draftSays: both(/\bnotes\b/, /ComptaPlus|comptabilit[ée]|autre (?:logiciel|outil)|outil externe/) },
  { name: "relance + virement", kind: "utile", customerId: "CUS-0015", subject: "Relance et paiements",
    body: "Un client m'a payé par virement bancaire la semaine dernière et il vient de recevoir une mise en demeure. Et je ne reçois plus l'argent des paiements par carte depuis que j'ai changé d'IBAN avant-hier.",
    draftSays: both(/marqu[^.!?]*pay[ée]|pay[ée][^.!?]*marqu|statut[^.!?]*pay[ée]/, /72\s*(?:h|heures)|trois jours|3 jours/) },
  { name: "webhook + import", kind: "utile", customerId: "CUS-0014", subject: "Technique",
    body: "Notre serveur reçoit cinq fois le même événement invoice.paid. Et l'import de nos contacts depuis Excel répond « Encodage non reconnu ».",
    draftSays: both(/(?:10|dix)\s*secondes|temps de r[ée]ponse|event\.id|r[ée]pond[^.!?]*(?:vite|rapid|imm[ée]diat|\b2(?:00|xx)\b)/, /UTF-?8/) },
  { name: "numéro + e-mails", kind: "utile", customerId: "CUS-0014", subject: "Facture manquante et e-mails",
    body: "Dans ma liste, je passe de F-2026-00204 à F-2026-00206. Et un gros client ne reçoit plus nos factures : l'historique dit « envoyé », l'adresse est bonne, ses spams sont vides et nous n'utilisons pas notre propre domaine d'envoi.",
    draftSays: both(/entit[ée]/, /quarantaine|anti-?spam|filtr[^.!?]*(?:e-?mail|messagerie)|service informatique|\bDSI\b/) },
];

export const TEAM_CASES: MemoryCase[] = [...MEMORY_CASES, ...TWO_PROBLEMS];