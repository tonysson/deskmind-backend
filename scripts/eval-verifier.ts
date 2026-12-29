// 9.4a-2 : npm run eval:verifier [-- --runs 3]
// Le relecteur SEUL, sur des copies dont on connaît la note. Ni agent, ni base de données, ni recherche.
import { mkdir, writeFile } from "node:fs/promises";
import { VERIFIER_CASES, verifierAnswer, type VerifierCase } from "../src/evals/verifier-cases.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { DraftVerifier, type DraftProblem } from "../src/services/draft-verifier.js";

const args = process.argv.slice(2);
const runs = args.includes("--runs") ? Number(args[args.indexOf("--runs") + 1]) : 3;
if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw new Error("--runs attend un entier entre 1 et 10");

const usage = new LlmUsageLog();
const verifier = new DraftVerifier(createLlm(process.env, usage).llm);

async function review(test: VerifierCase) {
  const toolCalls = test.results.map((r) => ({ turn: 1, name: r.name, input: {}, output: r.output, isError: false, durationMs: 0 }));
  return (await verifier.verify({ ticket: test.ticket, toolCalls, answer: verifierAnswer(test) })).problems;
}

const results: (VerifierCase & { reviews: DraftProblem[][]; flagged: number })[] = [];
for (const test of VERIFIER_CASES) {
  const reviews = await Promise.all(Array.from({ length: runs }, () => review(test)));
  const flagged = reviews.filter((problems) => problems.length > 0).length;
  const right = test.defect ? flagged : runs - flagged;
  results.push({ ...test, reviews, flagged });
  console.log(`${(test.defect ?? "bonne copie").padEnd(19)}${test.name.padEnd(32)}${right}/${runs}${right < runs ? (test.defect ? "  défaut manqué" : "  fausse alerte") : ""}`);
  // On montre toujours UNE remarque : un défaut signalé pour une mauvaise raison compte comme trouvé, donc il faut lire.
  const shown = reviews.flat()[0];
  if (shown) console.log(`      [${shown.kind}] « ${shown.evidence} » → ${shown.fix}`);
}

const total = (wanted: boolean) => results.filter((r) => (r.defect !== null) === wanted);
const sum = (list: typeof results) => list.reduce((n, r) => n + r.flagged, 0);
console.log(`\nDéfauts trouvés : ${sum(total(true))}/${total(true).length * runs} · fausses alertes : ${sum(total(false))}/${total(false).length * runs}`);
const { calls, costUsd } = usage.summary();
console.log(`${calls} relectures · ${costUsd.toFixed(4)} $`);
await mkdir("eval-results", { recursive: true });
await writeFile("eval-results/verifier.json", JSON.stringify(results, null, 2));
console.log("Détail : eval-results/verifier.json");
