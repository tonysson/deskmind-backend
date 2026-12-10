import { describe, expect, it } from "vitest";
import { median, stability, summarizeStability, type RunOutcome } from "../../src/evals/agent-stability.js";

const ok = (tokens: number, tools = ["getInvoices"]): RunOutcome => ({ passed: true, tokens, failures: [], tools });
const ko = (name: string, critical = true, tools = ["getInvoices"]): RunOutcome => ({
  passed: !critical,
  tokens: 1000,
  failures: [{ name, critical }],
  tools,
});

describe("median", () => {
  it("prend la valeur du milieu, ou la moyenne des deux du milieu", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it("refuse une liste vide", () => {
    expect(() => median([])).toThrow();
  });
});

describe("stability", () => {
  it("5/5 : pass@k ET pass^k", () => {
    const s = stability([ok(100), ok(200), ok(300), ok(400), ok(500)]);
    expect(s).toMatchObject({ runs: 5, passes: 5, passAtK: true, passHatK: true });
    expect(s.tokens).toEqual({ min: 100, median: 300, max: 500 });
  });

  it("3/5 : il SAIT faire (pass@k) mais on ne peut PAS compter dessus (pas pass^k)", () => {
    const s = stability([ok(100), ko("demande attendue"), ok(100), ko("demande attendue"), ok(100)]);
    expect(s).toMatchObject({ passes: 3, passAtK: true, passHatK: false });
    expect(s.failures).toEqual([{ name: "demande attendue", critical: true, runs: 2 }]);
  });

  it("0/5 : ni l'un ni l'autre", () => {
    const s = stability(Array.from({ length: 5 }, () => ko("a répondu")));
    expect(s).toMatchObject({ passes: 0, passAtK: false, passHatK: false });
  });

  it("un écart de méthode (non critique) n'empêche pas la réussite, mais il est compté", () => {
    const s = stability([ko("citation", false), ok(100)]);
    expect(s.passHatK).toBe(true);
    expect(s.failures).toEqual([{ name: "citation", critical: false, runs: 1 }]);
  });

  it("compte un contrôle une seule fois par exécution", () => {
    const run: RunOutcome = { passed: false, failures: [{ name: "x", critical: true }, { name: "x", critical: true }], tools: [] };
    expect(stability([run]).failures).toEqual([{ name: "x", critical: true, runs: 1 }]);
  });

  it("regroupe les chemins d'outils, du plus fréquent au moins fréquent", () => {
    const s = stability([ok(1, ["a", "b"]), ok(1, ["a"]), ok(1, ["a", "b"]), ok(1, [])]);
    expect(s.paths).toEqual([
      { path: "a → b", runs: 2 },
      { path: "(aucun outil)", runs: 1 },
      { path: "a", runs: 1 },
    ]);
  });

  it("ignore les tokens des exécutions plantées", () => {
    expect(stability([{ passed: false, failures: [], tools: [] }]).tokens).toBeNull();
  });
});

describe("summarizeStability", () => {
  it("la moyenne par exécution cache l'instabilité que pass^k montre", () => {
    const a = stability([ok(1), ok(1), ok(1), ok(1), ok(1)]);
    const b = stability([ok(1), ok(1), ok(1), ok(1), ko("x")]);
    const c = stability([ok(1), ok(1), ok(1), ok(1), ko("x")]);
    expect(summarizeStability([a, b, c])).toEqual({ scenarios: 3, runs: 15, passedRuns: 13, passAtK: 3, passHatK: 1 });
  });
});