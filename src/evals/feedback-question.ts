import { normalizeQuestion } from "../cache/answer-cache-key.js";
import { detectPersonalData } from "../knowledge/detect-personal-data.js";
import type { DocumentMetadata } from "../types/knowledge.js";
import type { GoldenQuestion } from "./golden-qa.js";

export interface FeedbackQuestionInput {
  question: string; // réécrite par un humain, sans nom ni détail personnel
  answer: string; // la bonne réponse, vérifiée dans le document
  sources: string[]; // les documents qui auraient dû être trouvés
  lang: string;
}

// 5.10d : un 👎 devient une question de référence. Fonction PURE : elle vérifie tout, ou elle refuse avec une phrase claire.
export function toFeedbackQuestion(
  input: FeedbackQuestionInput,
  documents: Pick<DocumentMetadata, "id" | "tenant" | "audience">[], // les documents du dépôt (data/kb)
  existing: Pick<GoldenQuestion, "id" | "question">[],
): GoldenQuestion {
  const question = input.question.trim();
  const answer = input.answer.trim();
  if (question === "") throw new Error("La question est vide.");
  if (answer === "") throw new Error("La bonne réponse est vide : écris-la après avoir relu le document.");
  if (input.sources.length === 0) throw new Error("Indique au moins un document attendu.");

  // Ce fichier va dans Git, où rien ne s'efface vraiment. Un filet, pas une garantie : un NOM n'est pas détecté.
  const personal = detectPersonalData(`${question}\n${answer}`);
  if (personal.length > 0) {
    throw new Error(`Donnée personnelle détectée (${personal.map((f) => `${f.kind} ${f.preview}`).join(", ")}). Réécris la question sans elle.`);
  }

  const same = existing.find((q) => normalizeQuestion(q.question) === normalizeQuestion(question));
  if (same) throw new Error(`Cette question existe déjà : ${same.id}.`);

  const found = input.sources.map((id) => {
    const document = documents.find((d) => d.id === id);
    // La CI part d'une base neuve, remplie avec data/kb : un document importé par l'écran n'y sera jamais trouvé.
    if (!document) throw new Error(`Document « ${id} » introuvable dans data/kb. Un document importé par l'écran doit d'abord être ajouté au dépôt.`);
    return document;
  });
  const tenant = found[0]!.tenant;
  if (found.some((d) => d.tenant !== tenant)) throw new Error("Tous les documents doivent appartenir au même tenant.");

  const numbers = existing.map((q) => Number(/^FB-(\d+)$/.exec(q.id)?.[1] ?? 0));
  return {
    id: `FB-${String(Math.max(0, ...numbers) + 1).padStart(3, "0")}`,
    tenant,
    // Un client final ne voit pas les documents internes : avec « public », la question serait impossible à réussir.
    audience: found.some((d) => d.audience === "internal") ? "agent" : "public",
    lang: input.lang,
    type: "feedback", // eval:retrieval affiche une ligne par type : on suivra les 👎 à part
    difficulty: 2,
    question,
    expected_answer: answer,
    expected_sources: input.sources,
    forbidden_sources: [],
  };
}