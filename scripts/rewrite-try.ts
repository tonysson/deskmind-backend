// 5.6a : voir ce que la réécriture fait d'une question, AVANT de la brancher où que ce soit.
// Usage : npm run rewrite:try                        (des messages de clients d'exemple)
//         npm run rewrite:try -- "ma question"       (la tienne)
// Appelle le vrai LLM (LLM_PROVIDER=anthropic dans .env). Aucune recherche, aucun embedding.
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import { estimateCostUsd } from "../src/llm/pricing.js";
import { QueryRewriter } from "../src/retrieval/query-rewriter.js";

// Des messages comme les clients les écrivent vraiment : bruit, oral, fautes, plusieurs questions à la fois.
const EXAMPLES = [
  "bonjour, j'ai été débité 2 fois ce mois ci pour mon abonnement !!! c'est quoi ce bordel, je veux être remboursé",
  "Salut, notre compta dit que la facture F-2026-00412 a été refusée par la plateforme, ça veut dire quoi et comment on la renvoie ?",
  "on est 25 dans la boite, quel plan il nous faut et est-ce qu'on peut se connecter avec nos comptes google ?",
  "Hi, can I pay in USD with Factura Pay?",
  "c koi le delai pr resilier",
];

const questions = process.argv.slice(2).length > 0 ? process.argv.slice(2) : EXAMPLES;
const rewriter = new QueryRewriter(createLlm(process.env, new LlmUsageLog()).llm);

let totalCost = 0;
for (const question of questions) {
  const result = await rewriter.rewrite(question);
  const cost = estimateCostUsd(result.model, result.usage) ?? 0;
  totalCost += cost;
  console.log(`\n« ${question} »`);
  for (const [i, q] of result.queries.entries()) console.log(`  ${i + 1}. ${q}`);
  console.log(`  (${result.durationMs} ms, ${result.usage.inputTokens} + ${result.usage.outputTokens} tokens, ${cost.toFixed(6)} $)`);
}
console.log(`\n${questions.length} message(s) · ${totalCost.toFixed(6)} $ au total`);