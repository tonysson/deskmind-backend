// combien coûterait « tout mettre dans le prompt » ? sans le RAG

import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";
import { estimateCostUsd } from "../src/llm/pricing.js";

const docs = await loadKnowledgeBase("data/kb");

// Approximation classique : ~4 caractères par token. (On mesurera le vrai chiffre avec l'API plus tard.)
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

const rows = new Map<string, { docs: number; tokens: number }>();
for (const doc of docs) {
  const key = `${doc.tenantId} / ${doc.audience}`;
  const row = rows.get(key) ?? { docs: 0, tokens: 0 };
  row.docs += 1;
  row.tokens += estimateTokens(doc.content);
  rows.set(key, row);
}
console.table(Object.fromEntries(rows));

const factura = docs.filter((d) => d.tenantId === "factura");
const tokens = factura.reduce((sum, d) => sum + estimateTokens(d.content), 0);
console.log(`\nToute la base Factura ≈ ${tokens} tokens à CHAQUE question.`);
for (const model of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
  const perQuestion = estimateCostUsd(model, { inputTokens: tokens, outputTokens: 0 }) ?? 0;
  console.log(`${model.padEnd(18)} ${perQuestion.toFixed(4)} $ / question → ${(perQuestion * 10_000).toFixed(0)} $ pour 10 000 questions`);
}