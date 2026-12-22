import { describe, expect, it } from "vitest";
import { type AnswerCacheKeyParts, answerCacheKey, normalizeQuestion } from "../../src/cache/answer-cache-key.js";

const BASE: AnswerCacheKeyParts = {
  filter: { tenantId: "factura", audiences: ["public", "internal"] },
  question: "Combien coûte le plan Pro ?",
  knowledgeVersion: "7",
  pipeline: "claude-haiku-5-5/v1",
};
const key = (change: Partial<AnswerCacheKeyParts> = {}) => answerCacheKey({ ...BASE, ...change });

describe("answerCacheKey (5.8a) : ce qui change la réponse change la clé", () => {
  it("PIÈGE 1 : un client public n'a jamais la clé d'un agent interne", () => {
    expect(key({ filter: { tenantId: "factura", audiences: ["public"] } })).not.toBe(key());
  });

  it("même question chez un autre tenant → autre clé", () => {
    expect(key({ filter: { tenantId: "stocky", audiences: ["public", "internal"] } })).not.toBe(key());
  });

  it("PIÈGE 2 : la documentation a changé → autre clé, l'ancien prix n'est plus trouvé", () => {
    expect(key({ knowledgeVersion: "8" })).not.toBe(key());
  });

  it("autre modèle ou autre prompt → autre clé", () => {
    expect(key({ pipeline: "claude-haiku-5-5/v2" })).not.toBe(key());
  });

  it("mêmes droits dans un autre ordre → même clé", () => {
    expect(key({ filter: { tenantId: "factura", audiences: ["internal", "public"] } })).toBe(key());
  });

  it("la question n'est pas lisible dans la clé", () => {
    expect(key()).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("normalizeQuestion (5.8a)", () => {
  it("majuscules, espaces et ponctuation finale ne comptent pas", () => {
    expect(normalizeQuestion("  COMBIEN coûte  le plan Pro\u00a0?? ")).toBe("combien coûte le plan pro");
    expect(key({ question: "combien coûte le plan pro" })).toBe(key());
  });

  it("deux questions différentes restent différentes", () => {
    expect(normalizeQuestion("Prix du Pro ?")).not.toBe(normalizeQuestion("Prix du Pro annuel ?"));
    expect(normalizeQuestion("Quel crédit pour 98,7 % ?")).not.toBe(normalizeQuestion("Quel crédit pour 99,7 % ?"));
  });
});