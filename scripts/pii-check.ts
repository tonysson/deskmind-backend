// 5.5a : quelles données personnelles un fichier contient-il ? Tout se passe EN LOCAL : rien n'est envoyé.
// Usage : npm run pii:check -- mon-cv.pdf   (ou un .md)
import { readFile } from "node:fs/promises";
import { countByKind, detectPersonalData, maskPersonalData } from "../src/knowledge/detect-personal-data.js";
import { extractPdf } from "../src/knowledge/extract-pdf.js";

const path = process.argv[2];
if (!path) {
  console.error("Usage : npm run pii:check -- <fichier.md|fichier.pdf>");
  process.exit(1);
}

// Un PDF passe d'abord par la MÊME extraction que le worker : on contrôle ce qui serait vraiment indexé.
const text = path.toLowerCase().endsWith(".pdf")
  ? (await extractPdf(new Uint8Array(await readFile(path)))).markdown
  : await readFile(path, "utf8");

const findings = detectPersonalData(text);
console.log(`${findings.length} donnée(s) personnelle(s) :`, countByKind(findings));
for (const f of findings) console.log(`  ${f.kind.padEnd(5)}  ${f.preview}`);
console.log("\nDébut du texte masqué (ce que verrait le LLM en 5.5b) :\n");
console.log(maskPersonalData(text, findings).slice(0, 600));