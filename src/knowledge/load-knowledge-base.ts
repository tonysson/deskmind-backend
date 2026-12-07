import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { KnowledgeDocument } from "../types/knowledge.js";
import { parseKnowledgeDocument } from "./parse-document.js";

// Lit tous les .md d'un dossier (et de ses sous-dossiers). Les PDF viendront plus tard.
export async function loadKnowledgeBase(dir: string): Promise<KnowledgeDocument[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort(); // ordre stable d'une machine à l'autre

  const documents: KnowledgeDocument[] = [];
  for (const file of files) {
    documents.push(parseKnowledgeDocument(await readFile(file, "utf8"), path.relative(dir, file)));
  }

  const ids = new Set<string>();
  for (const doc of documents) {
    if (ids.has(doc.id)) throw new Error(`Identifiant de document en double : ${doc.id}`);
    ids.add(doc.id);
  }
  return documents;
}