// Usage : npm run embed:hello
// Version 2 : le script ne parle plus à OpenAI directement, il passe par notre EmbeddingProvider.
import OpenAI from "openai";
import type { EmbeddingProvider } from "../src/embeddings/embedding-provider.js";
import { OpenAiEmbeddingProvider } from "../src/embeddings/openai-embedding-provider.js";

const openai = new OpenAiEmbeddingProvider(new OpenAI()); // lit OPENAI_API_KEY dans le .env
const embeddings: EmbeddingProvider = openai; // à partir d'ici, le code ne connaît que l'interface

const question = "J'ai été prélevé deux fois";
const passages = [
  "Erreur de facturation : en cas de double prélèvement, remboursement sous 10 jours.",
  "I was charged twice on my credit card.",
  "Les relances automatiques partent à 9 h, du lundi au vendredi.",
];

const [q] = await embeddings.embedQueries([question]);
const vectors = await embeddings.embedPassages(passages);
if (!q) throw new Error("Aucun vecteur reçu");

const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);

console.log(`Modèle : ${embeddings.model} (${embeddings.dimensions} dimensions)`);
console.log(`\nQuestion : « ${question} »\n`);
passages.forEach((passage, i) => {
  const v = vectors[i];
  if (v) console.log(`${dot(q, v).toFixed(3)}  ←  ${passage}`);
});
console.log(`\nConsommation : ${openai.usage.tokens} tokens, ${openai.usage.costUsd?.toFixed(8)} $`);