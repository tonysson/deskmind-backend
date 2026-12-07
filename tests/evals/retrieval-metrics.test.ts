import { describe, expect, it } from "vitest";
import { mean, recallAtK, reciprocalRank, uniqueInOrder } from "../../src/evals/retrieval-metrics.js";

describe("métriques de recherche", () => {
  it("uniqueInOrder garde la première apparition de chaque document", () => {
    expect(uniqueInOrder(["a", "b", "a", "c", "b"])).toEqual(["a", "b", "c"]);
  });

  it("recallAtK compte la part des documents attendus trouvés dans le top k", () => {
    expect(recallAtK(["a", "b", "c"], ["a"], 5)).toBe(1);
    expect(recallAtK(["a", "b", "c"], ["a", "z"], 5)).toBe(0.5);
    expect(recallAtK(["x", "y", "a"], ["a"], 2)).toBe(0); // trouvé, mais trop loin
    expect(recallAtK([], [], 5)).toBe(1); // rien à trouver
  });

  it("reciprocalRank récompense le bon document placé en tête", () => {
    expect(reciprocalRank(["a", "b"], ["a"])).toBe(1);
    expect(reciprocalRank(["x", "y", "a"], ["a", "b"])).toBeCloseTo(1 / 3);
    expect(reciprocalRank(["x", "y"], ["a"])).toBe(0);
  });

  it("mean d'une liste vide vaut 0", () => {
    expect(mean([])).toBe(0);
    expect(mean([1, 0, 0.5])).toBe(0.5);
  });
});