import { describe, expect, it } from "vitest";
import type { ClassifyResult, DocumentClassification } from "../../src/knowledge/document-classifier.js";
import { ImportGuard } from "../../src/knowledge/import-guard.js";

// 5.5d : la relecture complète n'intervient pas dans check() : un faux qui échoue s'il est appelé.
const NO_REVIEW = {
  review: async () => {
    throw new Error("review() ne doit pas être appelé par check()");
  },
};

// Un faux classifieur : il compte ses appels et renvoie le verdict demandé.
function classifier(overrides: Partial<DocumentClassification> = {}) {
  const calls: string[] = [];
  const classification: DocumentClassification = {
    supportDocument: true, aboutPerson: false, suspiciousInstructions: false, kind: "guide utilisateur", reason: "Explique une fonction.",
    ...overrides,
  };
  return {
    calls,
    async classify(filename: string): Promise<ClassifyResult> {
      calls.push(filename);
      const accepted = classification.supportDocument && !classification.aboutPerson && !classification.suspiciousInstructions;
      return { classification, accepted, model: "claude-haiku-5-5", usage: { inputTokens: 900, outputTokens: 60 } };
    },
  };
}

describe("ImportGuard (5.5c)", () => {
  it("données personnelles → refusé SANS appeler le LLM, avec les types, les comptes et des exemples MASQUÉS", async () => {
    const llm = classifier();
    const guard = new ImportGuard(llm, NO_REVIEW);

    const rejection = await guard.check("cv.md", "Contact : camille.moreau@gmail.com, 06 12 34 56 78 ou camille.moreau@gmail.com");

    expect(llm.calls).toEqual([]); // le moins cher d'abord : le LLM n'est pas payé
    expect(rejection).toMatchObject({
      stage: "personal_data",
      findings: [
        { kind: "email", count: 2 },
        { kind: "phone", count: 1 },
      ],
    });
    expect(rejection?.reason).toBe(
      "Données personnelles repérées : e-mail (2), téléphone (1). Retire-les du fichier source, puis importe-le de nouveau.",
    );
    expect(JSON.stringify(rejection)).not.toContain("camille.moreau@gmail.com"); // jamais la valeur en clair
    expect(JSON.stringify(rejection)).not.toContain("06 12 34 56 78");
  });

  it("rien de repérable, document de support → accepté (null), le LLM a été consulté une fois", async () => {
    const llm = classifier();

    expect(await new ImportGuard(llm, NO_REVIEW).check("guide.md", "Pour exporter une facture, ouvrez le menu Factures.")).toBeNull();
    expect(llm.calls).toEqual(["guide.md"]);
  });

  it("refus du LLM → la phrase vient de NOTRE code, la justification du modèle est gardée à part", async () => {
    const guard = new ImportGuard(classifier({ supportDocument: false, aboutPerson: true, kind: "CV", reason: "Parcours d'une personne." }), NO_REVIEW);

    expect(await guard.check("cv.md", "Camille Moreau, développeuse.")).toEqual({
      stage: "classification",
      reason: "Le document porte sur une personne identifiable (CV).",
      kind: "CV",
      modelReason: "Parcours d'une personne.",
      supportDocument: false,
      aboutPerson: true,
      suspiciousInstructions: false,
      model: "claude-haiku-5-5",
    });
  });

  it("instructions suspectes : c'est la raison montrée en premier, même sur un document de support", async () => {
    const guard = new ImportGuard(classifier({ suspiciousInstructions: true }), NO_REVIEW);

    expect((await guard.check("faq.md", "…"))?.reason).toMatch(/instructions adressées à une IA/);
  });
});