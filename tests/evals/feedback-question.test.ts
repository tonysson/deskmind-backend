import { describe, expect, it } from "vitest";
import { type FeedbackQuestionInput, toFeedbackQuestion } from "../../src/evals/feedback-question.js";

const documents = [
  { id: "factura/tarifs", tenant: "factura", audience: "public" as const },
  { id: "factura/gestes", tenant: "factura", audience: "internal" as const },
  { id: "stocky/tarifs", tenant: "stocky", audience: "public" as const },
];
const existing = [
  { id: "MQ-030", question: "Une vieille question" },
  { id: "FB-002", question: "Combien coûte le Pro ?" },
];
const add = (input: Partial<FeedbackQuestionInput> = {}) =>
  toFeedbackQuestion(
    { question: "Le Business est à combien ?", answer: "89 € HT par mois.", sources: ["factura/tarifs"], lang: "fr", ...input },
    documents,
    existing,
  );

describe("toFeedbackQuestion", () => {
  it("fabrique une question numérotée à la suite, avec le tenant du document", () => {
    expect(add()).toMatchObject({ id: "FB-003", tenant: "factura", audience: "public", type: "feedback", expected_sources: ["factura/tarifs"] });
  });

  it("se place en agent quand un document attendu est interne", () => {
    expect(add({ sources: ["factura/tarifs", "factura/gestes"] }).audience).toBe("agent");
  });

  it("refuse une donnée personnelle, sans la recopier dans le message", () => {
    const attempt = () => add({ question: "Je suis alice.martin@exemple.fr, le Business est à combien ?" });
    expect(attempt).toThrow(/Donnée personnelle/);
    expect(attempt).not.toThrow(/alice\.martin@exemple\.fr/);
  });

  it("refuse un doublon, à la casse et à la ponctuation près", () => {
    expect(() => add({ question: "  combien coûte le PRO ?" })).toThrow(/FB-002/);
  });

  it("refuse un document absent du dépôt, deux tenants mélangés, ou un champ vide", () => {
    expect(() => add({ sources: ["factura/importe-par-ecran"] })).toThrow(/introuvable dans data\/kb/);
    expect(() => add({ sources: ["factura/tarifs", "stocky/tarifs"] })).toThrow(/même tenant/);
    expect(() => add({ sources: [] })).toThrow(/au moins un document/);
    expect(() => add({ answer: " " })).toThrow(/réponse est vide/);
  });
});