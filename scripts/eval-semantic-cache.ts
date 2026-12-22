// Usage : npm run eval:semantic-cache
// 5.8c : AVANT de construire un cache sémantique, on mesure s'il peut marcher. Un tel cache ressert une réponse quand
// deux questions se ressemblent assez (cosinus de leurs embeddings ≥ un seuil). Ce script cherche si un tel seuil existe :
// il devrait garder les paires « même question » et rejeter les pièges (presque les mêmes mots, autre réponse).
import { readFile } from "node:fs/promises";
import OpenAI from "openai";
import { z } from "zod";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";
import { cosineSimilarity } from "../src/retrieval/similarity.js";

const pairSchema = z.object({
  id: z.string(),
  same: z.boolean(), // true = une même réponse convient aux deux questions
  a: z.string(),
  b: z.string(),
  why: z.string().optional(), // pour les pièges : les deux réponses, vérifiées dans la documentation
});

const lines = (await readFile("data/eval/question_pairs.jsonl", "utf8")).split("\n").filter((line) => line.trim() !== "");
const pairs = lines.map((line) => pairSchema.parse(JSON.parse(line)));

const embeddings = new OpenAiEmbeddingProvider(new OpenAI());
const vectors = await embeddings.embedQueries(pairs.flatMap((p) => [p.a, p.b])); // un seul appel pour tout
const scored = pairs
  .map((pair, i) => ({ ...pair, score: cosineSimilarity(vectors[2 * i] ?? [], vectors[2 * i + 1] ?? []) }))
  .sort((x, y) => y.score - x.score);

const same = scored.filter((p) => p.same);
const traps = scored.filter((p) => !p.same);

console.log(`${same.length} paires « même question », ${traps.length} pièges · ${embeddings.model}\n`);
console.log("De la plus ressemblante à la moins ressemblante (✓ même question, ✗ PIÈGE) :\n");
for (const p of scored) {
  console.log(`${p.score.toFixed(3)} ${p.same ? "✓" : "✗"} ${p.id}  ${p.a}  |  ${p.b}${p.why ? `  → ${p.why}` : ""}`);
}

// Pour chaque seuil : ce que le cache reconnaîtrait (utile), et les mauvaises réponses qu'il servirait (grave).
const THRESHOLDS = [0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.6, 0.5];
console.log("\nSi on resservait la réponse au-dessus d'un seuil :");
console.table(
  THRESHOLDS.map((threshold) => ({
    seuil: threshold,
    "reconnues (utile)": `${same.filter((p) => p.score >= threshold).length} / ${same.length}`,
    "MAUVAISES réponses": `${traps.filter((p) => p.score >= threshold).length} / ${traps.length}`,
  })),
);

// Le seuil le plus bas sans AUCUNE erreur est juste au-dessus du piège le plus ressemblant.
const worst = traps[0];
if (worst) {
  const safe = same.filter((p) => p.score > worst.score).length;
  console.log(`Piège le plus ressemblant : ${worst.id} à ${worst.score.toFixed(3)}. Pour ne faire aucune erreur sur ce jeu,`);
  console.log(`le seuil doit être plus haut : le cache reconnaîtrait alors ${safe} question(s) sur ${same.length}.`);
}
console.log(`\nEmbeddings : ${embeddings.usage.tokens} tokens, ${embeddings.usage.costUsd?.toFixed(6)} $`);