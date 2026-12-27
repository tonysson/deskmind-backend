import type { Role } from "../auth/auth-context.js";
import type { ApprovalLevel, ApprovalScope } from "../types/approval.js";

// Qui doit valider un remboursement ou un geste commercial, selon son montant TTC.
// Source : base interne Factura, « Politique gestes commerciaux », section « Niveaux d'approbation ».
//   jusqu'à 100 €          → l'agent support, seul
//   de 100,01 € à 500 €    → un team lead
//   au-delà de 500 €       → le head of support
// Cette règle est dans le CODE : le LLM peut l'oublier (on l'a vu en 3.2 et 3.4), le code non.
export type { ApprovalLevel, ApprovalScope }; // les types vivent dans types/ (le repository en a besoin aussi)

export const APPROVAL_THRESHOLDS = {
  agentMaxCents: 10_000, // 100,00 €
  teamLeadMaxCents: 50_000, // 500,00 €
} as const;

export function requiredApprovalLevel(amountTtcCents: number): ApprovalLevel {
  if (!Number.isInteger(amountTtcCents) || amountTtcCents <= 0) {
    throw new RangeError(`Montant invalide : ${amountTtcCents} (entier de centimes > 0 attendu)`);
  }
  if (amountTtcCents <= APPROVAL_THRESHOLDS.agentMaxCents) return "agent";
  if (amountTtcCents <= APPROVAL_THRESHOLDS.teamLeadMaxCents) return "team_lead";
  return "head_of_support";
}

// La place de chaque rôle dans la chaîne d'approbation. null = hors de la chaîne.
// admin gère le compte (utilisateurs, réglages), pas l'argent : séparation des tâches.
// Record<Role, …> : un nouveau rôle ne compile pas tant qu'on n'a pas décidé ici.
const APPROVAL_RANK: Record<Role, number | null> = {
  agent: 1,
  team_lead: 2,
  head_of_support: 3,
  admin: null,
  operator: null, // 8.3b : ne tranche rien chez les clients
};

const LEVEL_RANK: Record<ApprovalLevel, number> = { agent: 1, team_lead: 2, head_of_support: 3 };

// Quatre yeux : au niveau agent (≤ 100 €), on peut traiter sa propre demande ; au-delà, jamais.
// Une seule fonction pour canApprove ET approvalScope : la règle n'est écrite qu'une fois.
function selfApprovalAllowed(level: ApprovalLevel): boolean {
  return level === "agent";
}

export type ApprovalDenial = "not_in_chain" | "role_too_low" | "self_approval";
export type ApprovalCheck = { allowed: true } | { allowed: false; reason: ApprovalDenial };

// Peut-il valider CETTE demande ?
//  - son rôle doit être dans la chaîne et au moins au niveau demandé (un niveau au-dessus peut valider) ;
//  - au-delà du niveau agent : principe des quatre yeux, on ne valide pas sa propre demande.
export function canApprove(
  approver: { userId: string; role: Role },
  request: { level: ApprovalLevel; requestedBy: string },
): ApprovalCheck {
  const rank = APPROVAL_RANK[approver.role];
  if (rank === null) return { allowed: false, reason: "not_in_chain" };
  if (rank < LEVEL_RANK[request.level]) return { allowed: false, reason: "role_too_low" };
  if (!selfApprovalAllowed(request.level) && approver.userId === request.requestedBy) {
    return { allowed: false, reason: "self_approval" };
  }
  return { allowed: true };
}

// 5.2d-2 : la MÊME règle que canApprove, mais pour TOUTE une liste : « quelles demandes cet utilisateur peut-il
// trancher ? ». Le repository s'en sert pour COMPTER en SQL (le badge « 3 à trancher ») sans charger les demandes.
// La règle reste ICI : le repository applique des données (des niveaux, un id), il ne décide rien.
// Un test vérifie que approvalScope et canApprove disent toujours la même chose.
export function approvalScope(approver: { userId: string; role: Role }): ApprovalScope {
  const rank = APPROVAL_RANK[approver.role];
  const levels = rank === null ? [] : (Object.keys(LEVEL_RANK) as ApprovalLevel[]).filter((level) => LEVEL_RANK[level] <= rank);
  return { levels, selfApprovalLevels: levels.filter(selfApprovalAllowed), userId: approver.userId };
}