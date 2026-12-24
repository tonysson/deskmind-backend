// Usage : npm run eval:gate          (après npm run eval:retrieval)
// 5.10c : compare les derniers résultats aux seuils de data/eval/gate.json. Code de sortie 1 si un contrôle échoue :
// c'est ce code que la CI regarde pour bloquer une pull request. Aucun appel payant ici.
import { readFile } from "node:fs/promises";
import { checkGate, evalResultSchema, gateRulesSchema } from "../src/evals/eval-gate.js";

const rules = gateRulesSchema.parse(JSON.parse(await readFile("data/eval/gate.json", "utf8")));
let blocked = false;

for (const rule of rules) {
  const file = `eval-results/${rule.file}`;
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    // Pas de mesure = pas de feu vert.
    console.log(`\n❌ ${rule.name} : ${file} introuvable. Lance d'abord l'éval.`);
    blocked = true;
    continue;
  }
  const result = evalResultSchema.parse(JSON.parse(raw));
  const checks = checkGate(result, rule);
  console.log(`\n${rule.name} (mesuré le ${result.date.slice(0, 16).replace("T", " à ")} UTC)`);
  for (const c of checks) console.log(`  ${c.ok ? "✅" : "❌"} ${c.label} : ${c.value} (attendu ${c.limit})`);
  if (checks.some((c) => !c.ok)) blocked = true;
}

console.log(blocked ? "\n⛔ BLOQUÉ : la qualité a baissé, ou la mesure n'est pas fiable." : "\n✅ Feu vert : la qualité tient.");
if (blocked) process.exitCode = 1;