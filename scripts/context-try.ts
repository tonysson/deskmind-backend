// 5.7d : voir les contextes que le LLM écrit pour chaque chunk, AVANT de les indexer où que ce soit.
// Usage : npm run context:try                                       (2 documents d'exemple)
//         npm run context:try -- factura/plans-et-tarifs            (un document du dépôt, par son id)
// Appelle le vrai LLM (LLM_PROVIDER=anthropic dans .env). Aucune écriture en base, aucun embedding.
import { chunkDocument } from "../src/knowledge/chunk-document.js";
import { ChunkContextualizer } from "../src/knowledge/chunk-contextualizer.js";
import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { estimateCostUsd } from "../src/llm/pricing.js";

const EXAMPLES = [
  "factura/creer-une-facture", // QA-027 : les 40 € noyés dans la liste des mentions obligatoires (#3)
  "factura/cgv-abonnement-remboursement", // MQ-007 : « vous gardez mes factures combien de temps ? » (Article 6)
];

const ids = process.argv.slice(2).length > 0 ? process.argv.slice(2) : EXAMPLES;
const docs = await loadKnowledgeBase("data/kb");
const contextualizer = new ChunkContextualizer(createLlm(process.env, new LlmUsageLog()).llm);

let total = 0;
for (const id of ids) {
  const doc = docs.find((d) => d.id === id);
  if (!doc) throw new Error(`Document inconnu : ${id}`);
  const chunks = chunkDocument(doc, { maxChars: 1200 }); // les mêmes chunks que l'indexation
  const result = await contextualizer.contextualize(doc, chunks);

  console.log(`\n═══ ${doc.title} (${id}) · ${chunks.length} chunks · ${doc.content.length} caractères`);
  for (const chunk of chunks) {
    console.log(`\n${chunk.id}  (${chunk.section.split(" > ").at(-1)})`);
    console.log(`  contexte : ${result.contexts.get(chunk.id)}`);
  }
  // Le même travail SANS cache : tous les tokens d'entrée au prix normal.
  const { inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens } = result.usage;
  const withoutCache = result.model
    ? (estimateCostUsd(result.model, { inputTokens: inputTokens + cacheWriteTokens + cacheReadTokens, outputTokens }) ?? 0)
    : 0;
  console.log(
    `\n  ${chunks.length} appels · ${result.durationMs} ms · entrée ${inputTokens} + cache écrit ${cacheWriteTokens} + cache relu ${cacheReadTokens} · sortie ${outputTokens}`,
  );
  console.log(`  coût ${result.costUsd.toFixed(6)} $ (sans cache : ${withoutCache.toFixed(6)} $)`);
  total += result.costUsd;
}
console.log(`\n${ids.length} document(s) · ${total.toFixed(6)} $ au total`);