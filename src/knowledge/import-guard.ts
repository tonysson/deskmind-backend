import type { DocumentRejection, DocumentReview } from "../repositories/knowledge-document-repository.js";
import type { KnowledgeChunk } from "../types/knowledge.js";
import { detectPersonalData, PERSONAL_DATA_KINDS, type PersonalDataFinding, type PersonalDataKind } from "./detect-personal-data.js";
import type { DocumentClassification, DocumentClassifier } from "./document-classifier.js";
import type { PersonalDataReviewer } from "./personal-data-review.js";

// 5.5c : LE garde-fou d'import. Il assemble 5.5a et 5.5b, dans l'ordre du moins cher au plus cher :
//   1. données personnelles repérables, sur TOUT le texte, en local (gratuit, instantané, déterministe) ;
//   2. seulement si rien n'est trouvé : le LLM, sur le début du texte (≈ 0,0002 $).
// null = accepté. Sinon : le refus, avec ses raisons, prêt à être enregistré et montré à l'admin.
export interface DocumentGuard {
  check(filename: string, text: string): Promise<DocumentRejection | null>;
  // 5.5d : APRÈS le découpage, sur un document accepté : la lecture complète qui signale (sans refuser).
  review(filename: string, chunks: KnowledgeChunk[]): Promise<DocumentReview>;
}

// Le nom lisible de chaque type de donnée (au singulier ; le compte est donné à côté).
const KIND_LABEL: Record<PersonalDataKind, string> = {
  email: "e-mail",
  phone: "téléphone",
  iban: "IBAN",
  card: "numéro de carte bancaire",
  nir: "numéro de sécurité sociale",
  api_key: "clé d'API",
  password: "mot de passe",
};

const MAX_EXAMPLES = 3; // par type : assez pour que l'admin retrouve l'endroit dans son fichier

export class ImportGuard implements DocumentGuard {
  constructor(
    private readonly classifier: Pick<DocumentClassifier, "classify">,
    private readonly reviewer: Pick<PersonalDataReviewer, "review">, // 5.5d
  ) {}

  async check(filename: string, text: string): Promise<DocumentRejection | null> {
    const findings = detectPersonalData(text);
    // Décision de Teyi (5.5) : un document avec des données personnelles est REFUSÉ, pas masqué.
    // Et on s'arrête là : inutile de payer le LLM pour un document déjà refusé.
    if (findings.length > 0) return personalDataRejection(findings);

    const { classification, accepted, model } = await this.classifier.classify(filename, text);
    if (accepted) return null;
    return {
      stage: "classification",
      reason: classificationReason(classification),
      kind: classification.kind,
      modelReason: classification.reason,
      supportDocument: classification.supportDocument,
      aboutPerson: classification.aboutPerson,
      suspiciousInstructions: classification.suspiciousInstructions,
      model,
    };
  }

  // 5.5d : simple délégation. Le garde-fou reste LE point d'entrée des contrôles d'import pour le service.
  review(filename: string, chunks: KnowledgeChunk[]): Promise<DocumentReview> {
    return this.reviewer.review(filename, chunks);
  }
}

export function personalDataRejection(findings: PersonalDataFinding[]): DocumentRejection {
  // Dans l'ordre de PERSONAL_DATA_KINDS : le même ordre à chaque fois, quel que soit le document.
  const groups = PERSONAL_DATA_KINDS.map((kind) => {
    const ofKind = findings.filter((f) => f.kind === kind);
    // preview = la valeur PARTIELLEMENT masquée (5.5a). La valeur en clair n'est jamais recopiée.
    return { kind, count: ofKind.length, examples: [...new Set(ofKind.map((f) => f.preview))].slice(0, MAX_EXAMPLES) };
  }).filter((g) => g.count > 0);
  const list = groups.map((g) => `${KIND_LABEL[g.kind]} (${g.count})`).join(", ");
  return {
    stage: "personal_data",
    reason: `Données personnelles repérées : ${list}. Retire-les du fichier source, puis importe-le de nouveau.`,
    findings: groups,
  };
}

// La phrase est écrite par NOTRE code, à partir des faits donnés par le LLM : la plus grave d'abord.
// La justification du modèle est gardée à part (modelReason) : utile, mais ce n'est pas elle qui décide.
export function classificationReason(c: DocumentClassification): string {
  if (c.suspiciousInstructions) return "Le document contient des instructions adressées à une IA (tentative d'injection possible).";
  if (c.aboutPerson) return `Le document porte sur une personne identifiable (${c.kind}).`;
  return `Ce n'est pas un document de support (${c.kind}).`;
}