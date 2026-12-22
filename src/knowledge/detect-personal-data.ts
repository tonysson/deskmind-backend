import { electronicFormatIBAN, isValidIBAN } from "ibantools";
import { findPhoneNumbersInText } from "libphonenumber-js";
import { API_KEY } from "../policies/sensitive-data.js";

// 5.5a : repérer les données personnelles d'un texte AVANT de l'envoyer à qui que ce soit (LLM, OpenAI).
// Tout se fait EN LOCAL, sans modèle : des formes reconnaissables, confirmées par une CLÉ DE CONTRÔLE
// quand il en existe une (IBAN mod 97, carte Luhn, sécurité sociale mod 97). Un nombre au hasard ne passe pas.
// Limite assumée : un NOM ou une ADRESSE écrits en clair ne sont pas repérés ici (5.5b : le LLM).
//
// Cousin de policies/sensitive-data.ts (3.7), qui MASQUE les questions et les tickets avant le LLM.
// Même idée, autre compromis : là-bas on masque et on continue, donc un faux positif ne coûte presque rien
// (pas de clé de Luhn exprès : on préfère masquer un SIRET que laisser passer une carte), et e-mail et
// téléphone sont GARDÉS (le support en a besoin). Ici, un faux positif REFUSE un document légitime :
// on exige les clés de contrôle, et un e-mail ou un téléphone de personne n'a rien à faire dans la base.

export const PERSONAL_DATA_KINDS = ["email", "phone", "iban", "card", "nir", "api_key", "password"] as const;
export type PersonalDataKind = (typeof PERSONAL_DATA_KINDS)[number];

export interface PersonalDataFinding {
  kind: PersonalDataKind;
  start: number; // position dans le texte (pour masquer)
  end: number;
  preview: string; // la valeur PARTIELLEMENT masquée : on ne recopie jamais la donnée en entier dans un log ou à l'écran
}

// L'étiquette qui remplace la donnée dans le texte masqué (5.5b l'envoie au LLM à la place de la donnée).
export const MASK_LABEL: Record<PersonalDataKind, string> = {
  email: "[EMAIL]",
  phone: "[TÉLÉPHONE]",
  iban: "[IBAN]",
  card: "[CARTE]",
  nir: "[N° SÉCU]",
  api_key: "[CLÉ API]",
  password: "[MOT DE PASSE]",
};

// Une adresse de SERVICE (support@, dpo@…) n'identifie pas une personne : un guide de support en contient.
// Un prénom.nom@ ou jean.dupont1987@gmail.com, oui.
const SERVICE_MAILBOXES = new Set([
  "contact", "support", "help", "aide", "info", "hello", "bonjour", "sales", "commercial", "billing",
  "facturation", "compta", "admin", "noreply", "no-reply", "dpo", "privacy", "security", "rgpd", "legal", "jobs",
]);

// L'extension (.com, .fr) est tout en minuscules OU tout en majuscules, et ne peut pas être suivie d'une minuscule.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:[a-z]{2,24}|[A-Z]{2,24})(?![a-z])/g;
// Un IBAN : 2 lettres, 2 chiffres, puis 11 à 30 caractères, souvent groupés par 4 avec des espaces.
const IBAN_CANDIDATE = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
// Une carte : 13 à 19 chiffres, groupés ou non (espaces ou tirets).
const CARD_CANDIDATE = /\b\d(?:[ -]?\d){12,18}\b/g;
// Un mot de passe ÉCRIT : « mot de passe : Soleil2026! », « password=… ». Plus strict que sensitive-data.ts :
// le séparateur doit être « : » ou « = » (pas « est » : « la connexion par mot de passe est désactivée »
// est une phrase de doc, pas un secret), et la valeur doit contenir un chiffre ou un symbole.
const PASSWORD = /\b(?:mot de passe|password|mdp)\s*[:=]\s*(?=\S*[\d!@#$%^&*?])(\S+)/gi;
// Sécurité sociale (NIR) : sexe, année, mois, département (2A/2B en Corse), commune, ordre, puis la clé.
const NIR_CANDIDATE = /\b([12])[ ]?(\d{2})[ ]?(0[1-9]|1[0-2]|[2-9]\d)[ ]?(\d{2}|2[AB])[ ]?(\d{3})[ ]?(\d{3})[ ]?(\d{2})\b/g;

export function detectPersonalData(text: string): PersonalDataFinding[] {
  const findings: PersonalDataFinding[] = [];
  const add = (kind: PersonalDataKind, start: number, value: string) =>
    findings.push({ kind, start, end: start + value.length, preview: preview(kind, value) });

  for (const m of text.matchAll(EMAIL)) {
    const local = m[0].split("@")[0]!.toLowerCase();
    if (!SERVICE_MAILBOXES.has(local)) add("email", m.index, m[0]);
  }
  // Les secrets d'abord : la même forme de clé que sensitive-data.ts (une seule définition).
  for (const m of text.matchAll(API_KEY)) add("api_key", m.index, m[0]);
  for (const m of text.matchAll(PASSWORD)) {
    const value = m[1]!; // seule la VALEUR est masquée : « mot de passe : [MOT DE PASSE] »
    add("password", m.index + m[0].length - value.length, value);
  }
  for (const m of text.matchAll(IBAN_CANDIDATE)) {
    if (isValidIBAN(electronicFormatIBAN(m[0]) ?? "")) add("iban", m.index, m[0]);
  }
  for (const m of text.matchAll(NIR_CANDIDATE)) {
    if (isValidNir(m)) add("nir", m.index, m[0]);
  }
  for (const m of text.matchAll(CARD_CANDIDATE)) {
    if (overlaps(findings, m.index, m.index + m[0].length)) continue; // déjà vu comme IBAN ou NIR
    if (luhn(m[0].replace(/\D/g, ""))) add("card", m.index, m[0]);
  }
  // Téléphones : libphonenumber-js (la bibliothèque de Google) connaît les plans de numérotation de chaque pays.
  // "FR" = pays par défaut pour un numéro écrit sans indicatif (06 12 34 56 78).
  // Seuls les numéros écrits COMME des téléphones comptent : « +33… » ou « 0… ». Sans ça, un SIREN
  // (123 456 789) ou un numéro de facture (2026-00042) passe pour un numéro français sans son 0.
  for (const phone of findPhoneNumbersInText(text, "FR")) {
    const raw = text.slice(phone.startsAt, phone.endsAt);
    if (!/^(\+|0)/.test(raw) || overlaps(findings, phone.startsAt, phone.endsAt)) continue;
    if (phone.number.isValid()) add("phone", phone.startsAt, raw);
  }
  return findings.sort((a, b) => a.start - b.start);
}

// Remplace chaque donnée trouvée par son étiquette : « appeler [TÉLÉPHONE] ». De la fin vers le début,
// pour que les positions des données restantes ne bougent pas.
export function maskPersonalData(text: string, findings: PersonalDataFinding[]): string {
  let masked = text;
  for (const f of [...findings].sort((a, b) => b.start - a.start)) {
    masked = masked.slice(0, f.start) + MASK_LABEL[f.kind] + masked.slice(f.end);
  }
  return masked;
}

// « 2 téléphones, 1 IBAN » : le résumé lisible pour l'admin (et pour le log, sans aucune valeur).
export function countByKind(findings: PersonalDataFinding[]): Partial<Record<PersonalDataKind, number>> {
  const counts: Partial<Record<PersonalDataKind, number>> = {};
  for (const f of findings) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
  return counts;
}

function overlaps(findings: PersonalDataFinding[], start: number, end: number): boolean {
  return findings.some((f) => start < f.end && end > f.start);
}

// La clé de Luhn (cartes bancaires) : on double un chiffre sur deux en partant de la droite.
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

// La clé du NIR : 97 - (les 13 chiffres modulo 97). En Corse, 2A → 19 et 2B → 18 pour le calcul.
function isValidNir(m: RegExpMatchArray): boolean {
  const [, sex, year, month, dept, commune, order, key] = m;
  const deptNumber = dept === "2A" ? "19" : dept === "2B" ? "18" : dept;
  const body = BigInt(`${sex}${year}${month}${deptNumber}${commune}${order}`);
  return 97n - (body % 97n) === BigInt(key!);
}

// On garde le début et la fin pour que l'admin retrouve la donnée dans son document, jamais le tout.
function preview(kind: PersonalDataKind, value: string): string {
  if (kind === "password") return "••••••"; // rien du tout : même 4 caractères d'un mot de passe en disent trop
  if (kind === "email") {
    const [local, domain] = value.split("@");
    return `${local!.slice(0, 1)}…@${domain}`;
  }
  const compact = value.replace(/\s/g, "");
  return `${compact.slice(0, 4)}…${compact.slice(-2)}`;
}