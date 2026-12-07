import { chunkDocument } from "../src/knowledge/chunk-document.js";
import { loadKnowledgeBase } from "../src/knowledge/load-knowledge-base.js";

const maxChars = Number(process.argv[2] ?? 1200);
const docs = await loadKnowledgeBase("data/kb");
const chunks = docs.flatMap((doc) => chunkDocument(doc, { maxChars }));

const sizes = chunks.map((c) => c.text.length).sort((a, b) => a - b);
const avg = Math.round(sizes.reduce((s, n) => s + n, 0) / sizes.length);
console.log(`maxChars = ${maxChars}`);
console.log(`${docs.length} documents → ${chunks.length} chunks`);
console.log(`taille (caractères) : min ${sizes[0]}, moyenne ${avg}, max ${sizes.at(-1)}`);
console.log(`chunks plus grands que maxChars : ${sizes.filter((n) => n > maxChars).length}`);

const example = chunks.find((c) => c.id === "factura/api-authentification-et-limites#2");
console.log("\nExemple :", { id: example?.id, section: example?.section });
console.log(example?.text);