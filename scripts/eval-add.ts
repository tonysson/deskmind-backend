// Usage : npm run eval:add -- --question "…" --answer "…" --source factura/plans-et-tarifs [--source …] [--lang fr]
// 5.10d : ajoute une question signalée (👎) au jeu des vrais messages de clients. Aucun appel payant.
// La question est ÉCRITE par un humain : elle n'est jamais recopiée de la base (données de clients, effacées après 30 jours).
import { appendFile, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";
import { toFeedbackQuestion } from "../src/evals/feedback-question.js";
import { loadGoldenQuestions } from "../src/evals/golden-qa.js";
import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";
import { parseDocumentMetadata } from "../src/knowledge/parse-document.js";

const FILE = "data/eval/messy_qa.jsonl";
const { values } = parseArgs({
  options: {
    question: { type: "string", default: "" },
    answer: { type: "string", default: "" },
    source: { type: "string", multiple: true, default: [] },
    lang: { type: "string", default: "fr" },
  },
});

// Les documents du dépôt : les Markdown, et les PDF (décrits par leur .meta.yaml).
const markdown = (await loadKnowledgeBase("data/kb")).map((d) => ({ id: d.id, tenant: d.tenantId, audience: d.audience }));
const metaFiles = (await readdir("data/kb", { recursive: true })).filter((f) => f.endsWith(".meta.yaml"));
const pdf = await Promise.all(
  metaFiles.map(async (f) => parseDocumentMetadata(parseYaml(await readFile(path.join("data/kb", f), "utf8")), f)),
);

try {
  const existing = await loadGoldenQuestions(FILE);
  const added = toFeedbackQuestion(
    { question: values.question, answer: values.answer, sources: values.source, lang: values.lang },
    [...markdown, ...pdf],
    existing,
  );
  const endsWithNewline = (await readFile(FILE, "utf8")).endsWith("\n");
  await appendFile(FILE, `${endsWithNewline ? "" : "\n"}${JSON.stringify(added)}\n`);
  console.log(`✅ ${added.id} ajoutée à ${FILE} (${added.tenant}, ${added.audience}) : ${added.question}`);
  console.log(`   Dans data/eval/gate.json, passe minQuestions des « vrais messages de clients » à ${existing.length + 1}.`);
} catch (error) {
  console.error(`❌ ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}