// 5.9b : voir comment une question de suivi est complétée, AVANT d'essayer dans l'application.
// Usage : npm run follow-up:try
// Appelle le vrai LLM (LLM_PROVIDER=anthropic dans .env). Aucune recherche, aucune base.
import { createLlm } from "../src/llm/create-llm-provider.js";
import { LlmUsageLog } from "../src/llm/llm-usage-log.js";
import type { PastExchange } from "../src/repositories/conversation-repository.js";
import { StandaloneQuestionWriter } from "../src/services/standalone-question-writer.js";

const REFUND: PastExchange = {
  question: "Quel est le delai de remboursement apres une resiliation en pro ?",
  answer: "Pour un abonnement mensuel, aucun remboursement n'est prévu. Pour un abonnement annuel, un remboursement au prorata est possible si la demande est faite dans les 30 jours.",
};
const PRICE: PastExchange = { question: "Combien coûte le plan Pro ?", answer: "Le plan Pro coûte 39 € HT par mois, avec 5 utilisateurs inclus." };

// « attendu » : ce qu'un humain comprendrait. À comparer à l'œil : il y a plusieurs bonnes formulations.
const CASES: { history: PastExchange[]; message: string; expected: string }[] = [
  { history: [REFUND], message: "et en busness ?", expected: "le remboursement après résiliation, en Business" },
  { history: [PRICE], message: "et si je paie à l'année ?", expected: "le prix annuel du plan Pro" },
  { history: [PRICE], message: "on est 8, ça fait combien ?", expected: "le prix du plan Pro pour 8 utilisateurs" },
  { history: [PRICE, REFUND], message: "et pour le premier plan dont on parlait, il y a un essai gratuit ?", expected: "l'essai gratuit du plan Pro" },
  { history: [REFUND], message: "Comment activer la double authentification ?", expected: "RECOPIÉE : le sujet change" },
  { history: [PRICE], message: "what about Business?", expected: "le prix du plan Business, EN ANGLAIS" },
  { history: [REFUND], message: "¿y para Enterprise?", expected: "le remboursement en Enterprise, EN ESPAGNOL" },
  { history: [PRICE], message: "merci !", expected: "recopié : rien à chercher" },
  { history: [REFUND], message: "ok super, bonne journée", expected: "recopié : rien à chercher" },
];

const writer = new StandaloneQuestionWriter(createLlm(process.env, new LlmUsageLog()).llm);
for (const { history, message, expected } of CASES) {
  const started = performance.now();
  const written = await writer.write(history, message);
  console.log(`\n« ${message} »   (${Math.round(performance.now() - started)} ms)`);
  console.log(`  compris : ${written}`);
  console.log(`  attendu : ${expected}`);
}