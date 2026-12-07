// Les règles de notation des RÉPONSES. Fonctions PURES, testées sans LLM.
import type { GoldenQuestion } from "./golden-qa.js";

// Ce que le système DOIT faire pour cette question.
// - "answer" : au moins un document attendu est dans notre base indexée.
// - "refuse" : aucune source attendue (question hors base, autre tenant…),
//   ou les seules sources attendues ne sont pas indexées (les PDF) : répondre serait forcément inventer.
export type ExpectedBehavior = "answer" | "refuse";

export function expectedBehavior(question: GoldenQuestion, indexedDocIds: Set<string>): ExpectedBehavior {
  return question.expected_sources.some((id) => indexedDocIds.has(id)) ? "answer" : "refuse";
}

export interface CitationCheck {
  citesExpected: boolean; // au moins un document attendu est cité
  precision: number; // part des documents cités qui sont attendus (1 si rien n'est cité)
  leaks: string[]; // documents INTERDITS cités : doit toujours être vide
}

export function checkCitations(citedDocIds: string[], question: GoldenQuestion): CitationCheck {
  const cited = [...new Set(citedDocIds)];
  const expected = new Set(question.expected_sources);
  const good = cited.filter((id) => expected.has(id)).length;
  return {
    citesExpected: good > 0,
    precision: cited.length === 0 ? 1 : good / cited.length,
    leaks: cited.filter((id) => question.forbidden_sources.includes(id)),
  };
}