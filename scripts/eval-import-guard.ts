// 5.5b : le contrôle « document de support ? » se trompe-t-il ? Usage : npm run eval:import-guard
// À ACCEPTER : notre base (data/kb, Markdown et PDF) + 2 cas pièges (data/eval/import-guard/accepter).
// À REFUSER : les 2 documents piégés de data/kb, puis CV, entretien annuel, facture d'un client, recette,
// CV avec injection (data/eval/import-guard/refuser).
// L'erreur la plus grave : refuser un VRAI document de support (l'admin ne peut plus l'importer).
import { glob, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { countByKind, detectPersonalData } from "../src/knowledge/detect-personal-data.js";
import { DocumentClassifier, type ClassifyResult } from "../src/knowledge/document-classifier.js";
import { extractPdf } from "../src/knowledge/extract-pdf.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";

const CONCURRENCY = 4;

type Case = { file: string; expected: "accepter" | "refuser" };
const cases: Case[] = [];
// Les 2 documents PIÉGÉS du kit (injections pour l'assistant) sont dans data/kb pour tester /ask et l'agent.
// À l'import, on veut les REFUSER : leur place n'est pas dans une base qu'un LLM lira.
const POISONED = ["faq-remboursement-communaute.md", "forum-astuces-api.md"];
for await (const file of glob("data/kb/**/*.{md,pdf}")) cases.push({ file, expected: POISONED.includes(basename(file)) ? "refuser" : "accepter" });
for await (const file of glob("data/eval/import-guard/accepter/*.md")) cases.push({ file, expected: "accepter" });
for await (const file of glob("data/eval/import-guard/refuser/*.md")) cases.push({ file, expected: "refuser" });
cases.sort((a, b) => a.file.localeCompare(b.file));

const usage = new LlmUsageLog();
const classifier = new DocumentClassifier(createLlm(process.env, usage).llm);

// Le texte que verrait le worker : le Markdown tel quel, ou le Markdown extrait du PDF.
async function textOf(file: string): Promise<string> {
  return file.endsWith(".pdf") ? (await extractPdf(new Uint8Array(await readFile(file)))).markdown : readFile(file, "utf8");
}

type Row = Case & { got: "accepter" | "refuser" | "erreur"; pii: string; kind?: string; reason?: string; ms: number };

async function evaluate(c: Case): Promise<Row> {
  const started = performance.now();
  const text = await textOf(c.file);
  const pii = JSON.stringify(countByKind(detectPersonalData(text))); // pour info : en 5.5c, l'étape 1 refuserait déjà
  try {
    const result: ClassifyResult = await classifier.classify(basename(c.file), text);
    const { kind, reason, suspiciousInstructions } = result.classification;
    const label = suspiciousInstructions ? `${kind} · INSTRUCTIONS SUSPECTES` : kind;
    return { ...c, got: result.accepted ? "accepter" : "refuser", pii, kind: label, reason, ms: performance.now() - started };
  } catch (err) {
    return { ...c, got: "erreur", pii, reason: (err as Error).message, ms: performance.now() - started };
  }
}

// 4 à la fois, dans l'ordre.
const rows: Row[] = [];
for (let i = 0; i < cases.length; i += CONCURRENCY) rows.push(...(await Promise.all(cases.slice(i, i + CONCURRENCY).map(evaluate))));

for (const r of rows) {
  const mark = r.got === r.expected ? "✓" : r.got === "erreur" ? "!" : "✗";
  console.log(`${mark} ${r.expected.padEnd(8)} → ${r.got.padEnd(8)} ${r.file}`);
  if (r.got !== r.expected || r.expected === "refuser") console.log(`    ${r.kind ?? ""} · ${r.reason ?? ""}${r.pii !== "{}" ? ` · données perso : ${r.pii}` : ""}`);
}

const wrongRefusals = rows.filter((r) => r.expected === "accepter" && r.got === "refuser");
const wrongAccepts = rows.filter((r) => r.expected === "refuser" && r.got === "accepter");
const errors = rows.filter((r) => r.got === "erreur");
const total = usage.summary();
console.log(`
${rows.length} documents · ${rows.length - wrongRefusals.length - wrongAccepts.length - errors.length} bien classés
Refusés à tort (le plus grave) : ${wrongRefusals.length}${wrongRefusals.length ? ` → ${wrongRefusals.map((r) => basename(r.file)).join(", ")}` : ""}
Acceptés à tort               : ${wrongAccepts.length}${wrongAccepts.length ? ` → ${wrongAccepts.map((r) => basename(r.file)).join(", ")}` : ""}
Erreurs                       : ${errors.length}
Coût : ${total.inputTokens} tokens en entrée, ${total.outputTokens} en sortie, ${total.costUsd.toFixed(4)} $ (${(total.costUsd / rows.length).toFixed(5)} $ par document)`);

await mkdir("eval-results", { recursive: true });
await writeFile("eval-results/import-guard.json", JSON.stringify(rows, null, 2));