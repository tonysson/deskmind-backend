import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import type { KnowledgeChunk, KnowledgeDocument } from "../types/knowledge.js";

export interface ChunkOptions {
  maxChars: number; // ~4 caractères par token → 1 200 caractères ≈ 300 tokens
}

interface Section {
  path: string[]; // ["Plans et tarifs Factura", "Comparatif des plans"]
  blocks: string[]; // paragraphes, listes, tableaux… séparés par une ligne vide
}


// 1) Découpe le Markdown en sections, selon les titres (#, ##, ###).
// On ne lit pas le texte ligne par ligne : un vrai parseur construit l'ARBRE du document (AST),
// où chaque nœud est un titre, un paragraphe, une liste, un tableau, un bloc de code…
function splitIntoSections(markdown: string): Section[] {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()], // GFM = GitHub Flavored Markdown : tableaux, listes de tâches, barré…
    mdastExtensions: [gfmFromMarkdown()],
  });

  const sections: Section[] = [];
  let current: Section = { path: [], blocks: [] };

  // On ne parcourt que les enfants DIRECTS de la racine : un tableau, une liste ou un bloc de code
  // y est UN seul nœud, donc UN seul bloc. Impossible de le couper au milieu.
  for (const node of tree.children) {
    if (node.type === "heading" && node.depth <= 3) {
      if (current.blocks.length > 0) sections.push(current);
      current = { path: [...current.path.slice(0, node.depth - 1), toString(node).trim()], blocks: [] };
      continue;
    }
    if (node.type === "thematicBreak") continue; // une ligne "---" n'apporte aucune information

    // On garde le Markdown d'origine du bloc (avec ses | de tableau, ses ** …) grâce à sa position.
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    const block = markdown.slice(start, end).trim();
    if (block) current.blocks.push(block);
  }
  if (current.blocks.length > 0) sections.push(current);
  return sections;
}
// 2) Regroupe les blocs d'une section en morceaux d'au plus maxChars, sans jamais couper un bloc.
function packBlocks(blocks: string[], maxChars: number): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const block of blocks) {
    if (current && current.length + 2 + block.length > maxChars) {
      pieces.push(current);
      current = block;
    } else {
      current = current ? `${current}\n\n${block}` : block;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

export function chunkDocument(doc: KnowledgeDocument, options: ChunkOptions): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];
  for (const section of splitIntoSections(doc.content)) {
    const sectionPath = section.path.length > 0 ? section.path.join(" > ") : doc.title;
    for (const piece of packBlocks(section.blocks, options.maxChars)) {
      chunks.push({
        id: `${doc.id}#${chunks.length}`,
        documentId: doc.id,
        tenantId: doc.tenantId,
        audience: doc.audience,
        title: doc.title,
        section: sectionPath,
        text: piece,
      });
    }
  }
  return chunks;
}