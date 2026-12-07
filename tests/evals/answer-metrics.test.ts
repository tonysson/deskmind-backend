import { describe, expect, it } from "vitest";
import { checkCitations, expectedBehavior } from "../../src/evals/answer-metrics.js";
import type { GoldenQuestion } from "../../src/evals/golden-qa.js";

function question(expected: string[], forbidden: string[] = []): GoldenQuestion {
  return {
    id: "QA-X", tenant: "factura", audience: "public", lang: "fr", type: "factual", difficulty: 1,
    question: "?", expected_answer: "!", expected_sources: expected, forbidden_sources: forbidden,
  };
}

const indexed = new Set(["factura/cgv", "factura/plans"]);

describe("expectedBehavior", () => {
  it("doit répondre si au moins une source attendue est indexée", () => {
    expect(expectedBehavior(question(["factura/plans", "factura/pdf/grille"]), indexed)).toBe("answer");
  });
  it("doit refuser sans source attendue, ou si les sources ne sont pas indexées (PDF)", () => {
    expect(expectedBehavior(question([]), indexed)).toBe("refuse");
    expect(expectedBehavior(question(["factura/pdf/grille"]), indexed)).toBe("refuse");
  });
});

describe("checkCitations", () => {
  it("mesure si un document attendu est cité, et la part de citations justes", () => {
    expect(checkCitations(["factura/cgv", "factura/plans", "factura/cgv"], question(["factura/cgv"]))).toEqual({
      citesExpected: true,
      precision: 0.5,
      leaks: [],
    });
  });
  it("signale un document interdit cité", () => {
    expect(checkCitations(["factura/interne"], question(["factura/cgv"], ["factura/interne"])).leaks).toEqual(["factura/interne"]);
  });
});