// 5.3a : regarder ce qu'un PDF contient VRAIMENT, avant d'écrire le moindre code d'indexation.
// Usage : npm run pdf:hello -- data/kb/factura/pdf/grille-tarifaire-2026.pdf
import { readFile } from "node:fs/promises";
import { extractText, getDocumentProxy, getMeta } from "unpdf";
import { extractPdf } from "../src/knowledge/extract-pdf.js";

const path = process.argv[2];
if (!path) {
  console.error("Usage : npm run pdf:hello -- <fichier.pdf>");
  process.exit(1);
}

// unpdf veut des octets (Uint8Array), pas un chemin : le même code marchera pour un fichier reçu par upload.
const bytes = new Uint8Array(await readFile(path));
// 5.3b : pdf.js « détache » le tableau qu'on lui donne (il le transfère, il devient vide).
// On lui passe une COPIE, pour pouvoir réutiliser `bytes` plus bas.
const pdf = await getDocumentProxy(bytes.slice());

// Les métadonnées que l'outil qui a fabriqué le PDF a bien voulu y mettre (souvent vides ou fausses).
const { info } = await getMeta(pdf);
console.log("Titre (métadonnées) :", info.Title ?? "(aucun)");
console.log("Produit par         :", info.Producer ?? "(inconnu)");

// mergePages: false → un texte PAR PAGE (on en aura besoin pour citer « page 2 »).
const { totalPages, text } = await extractText(pdf, { mergePages: false });
console.log("Pages               :", totalPages);

text.forEach((pageText, index) => {
  console.log(`\n========== page ${index + 1} (${pageText.length} caractères) ==========`);
  console.log(pageText);
});

// Libère la mémoire de pdf.js (important dans un worker qui traitera des centaines de fichiers).
await pdf.loadingTask.destroy();

// 5.3b : le même PDF, après reconstruction (titres, tableaux, paragraphes, pieds de page retirés).
const extracted = await extractPdf(bytes);
console.log(`\n========== Markdown reconstruit (titre : ${extracted.title ?? "aucun"}) ==========`);
console.log(extracted.markdown);