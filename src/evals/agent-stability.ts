// Un agent n'est pas déterministe : le même scénario peut réussir puis rater. On le rejoue donc N fois
// et on résume la STABILITÉ. Module pur (aucun appel réseau) : il se teste avec des chiffres posés à la main.

/** Ce qu'on retient d'UNE exécution d'un scénario. */
export type RunOutcome = {
  passed: boolean;
  tokens?: number; // absent si l'exécution a planté avant la fin
  failures: { name: string; critical: boolean }[]; // contrôles en échec (critiques ou écarts de méthode)
  tools: string[]; // la suite d'outils appelés : son « chemin »
};

export type FailureCount = { name: string; critical: boolean; runs: number };

export type Stability = {
  runs: number;
  passes: number;
  /** pass@k : réussi AU MOINS UNE FOIS sur k essais → « il SAIT faire ». */
  passAtK: boolean;
  /** pass^k : réussi À CHAQUE essai → « on peut COMPTER dessus ». C'est celui qui compte en production. */
  passHatK: boolean;
  tokens: { min: number; median: number; max: number } | null;
  failures: FailureCount[]; // triés du plus fréquent au moins fréquent
  paths: { path: string; runs: number }[]; // chemins d'outils distincts, du plus fréquent au moins fréquent
};

export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error("médiane d'une liste vide");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, { item: T; runs: number }> {
  const counts = new Map<string, { item: T; runs: number }>();
  for (const item of items) {
    const k = key(item);
    const entry = counts.get(k);
    if (entry) entry.runs++;
    else counts.set(k, { item, runs: 1 });
  }
  return counts;
}

export function stability(outcomes: readonly RunOutcome[]): Stability {
  if (outcomes.length === 0) throw new Error("aucune exécution à résumer");
  const passes = outcomes.filter((o) => o.passed).length;
  const tokens = outcomes.flatMap((o) => (o.tokens === undefined ? [] : [o.tokens]));

  // Un même contrôle compte UNE fois par exécution, même s'il apparaît deux fois dans la liste.
  const failures = [...countBy(outcomes.flatMap((o) => dedupe(o.failures)), (f) => f.name).values()]
    .map(({ item, runs }) => ({ name: item.name, critical: item.critical, runs }))
    .sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name));

  const paths = [...countBy(outcomes.map((o) => o.tools.join(" → ") || "(aucun outil)"), (p) => p).values()]
    .map(({ item, runs }) => ({ path: item, runs }))
    .sort((a, b) => b.runs - a.runs || a.path.localeCompare(b.path));

  return {
    runs: outcomes.length,
    passes,
    passAtK: passes > 0,
    passHatK: passes === outcomes.length,
    tokens: tokens.length ? { min: Math.min(...tokens), median: median(tokens), max: Math.max(...tokens) } : null,
    failures,
    paths,
  };
}

function dedupe(failures: RunOutcome["failures"]): RunOutcome["failures"] {
  return [...new Map(failures.map((f) => [f.name, f])).values()];
}

export type StabilitySummary = {
  scenarios: number;
  runs: number;
  passedRuns: number; // taux par exécution : la moyenne, qui CACHE l'instabilité
  passAtK: number; // nb de scénarios réussis au moins une fois
  passHatK: number; // nb de scénarios réussis à chaque fois
};

export function summarizeStability(all: readonly Stability[]): StabilitySummary {
  return {
    scenarios: all.length,
    runs: all.reduce((n, s) => n + s.runs, 0),
    passedRuns: all.reduce((n, s) => n + s.passes, 0),
    passAtK: all.filter((s) => s.passAtK).length,
    passHatK: all.filter((s) => s.passHatK).length,
  };
}