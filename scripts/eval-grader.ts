// 9.5b : npx tsx --env-file-if-exists=.env scripts/eval-grader.ts
// Peut-on faire confiance au noteur ? On compare ses notes avec celles qu'on connaît déjà.
// 9.5b-2 : deux paquets. RÉGLAGE = les réponses qui nous ont servi à corriger le prompt. CONTRÔLE = des réponses jamais regardées pour ça.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { AnswerGrader } from "../src/services/answer-grader.js";

interface Attempt { reason: string; answer: string | null }
type Saved = { name: string } & Record<string, Attempt[]>;
const PACKS = [
  { label: "RÉGLAGE", file: "eval-results/models.json", sides: ["haiku", "sonnet"] }, // 9.5a
  { label: "CONTRÔLE", file: "eval-results/team.json", sides: ["un"] }, // 9.4b : l'agent seul
];
const FORGOTTEN = "le brouillon ne donne pas la piste";

const usage = new LlmUsageLog();
const grader = new AnswerGrader(createLlm(process.env, usage).llm);
const report: Record<string, unknown> = {};

for (const { label, file, sides } of PACKS) {
  if (!existsSync(file)) {
    console.log(`\n${label} : ${file} n'existe pas, paquet ignoré`);
    continue;
  }
  const saved = JSON.parse(await readFile(file, "utf8")) as Saved[];
  // On garde les bonnes réponses, et celles qui ont CE défaut. Une réponse absente ou en erreur ne se note pas.
  const answers = saved.flatMap((test) =>
    sides.flatMap((side) => test[side] ?? []).flatMap(({ reason, answer }) =>
      answer && (reason === "" || reason === FORGOTTEN) ? [{ name: test.name, answer, bad: reason !== "" }] : [],
    ),
  );
  const graded: ((typeof answers)[number] & { ok: boolean; forgotten: string[] })[] = [];
  for (let i = 0; i < answers.length; i += 5) {
    graded.push(...(await Promise.all(answers.slice(i, i + 5).map(async (a) => ({ ...a, ...(await grader.grade(a.answer)) })))));
  }

  const bad = graded.filter((g) => g.bad);
  const good = graded.filter((g) => !g.bad);
  const missed = bad.filter((g) => g.ok);
  const alerts = good.filter((g) => !g.ok);
  console.log(`\n${label}`);
  console.log(`  mauvaises réponses trouvées : ${bad.length - missed.length}/${bad.length}`);
  console.log(`  bonnes réponses signalées   : ${alerts.length}/${good.length}`);
  for (const g of missed) console.log(`  [manquée]  ${g.name}`);
  for (const g of alerts) console.log(`  [signalée] ${g.name} : ${g.forgotten.join(" | ")}`);
  report[label] = graded;
}

const { calls, costUsd } = usage.summary();
console.log(`\n${calls} notes · ${costUsd.toFixed(4)} $`);
await writeFile("eval-results/grader.json", JSON.stringify(report, null, 2));
console.log("Détail (réponses comprises) : eval-results/grader.json");