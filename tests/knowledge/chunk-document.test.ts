import { describe, expect, it } from "vitest";
import { chunkDocument } from "../../src/knowledge/chunk-document.js";
import type { KnowledgeDocument } from "../../src/types/knowledge.js";

function doc(content: string): KnowledgeDocument {
  return {
    id: "t/doc", tenantId: "t", title: "Doc", product: "core", version: "v4",
    audience: "internal", source: "official", trust: "trusted", lang: "fr", updatedAt: "2026-09-15", content,
  };
}

const table = "| Plan | Prix |\n|---|---|\n| Pro | 39 € |\n| Business | 89 € |";

describe("chunkDocument", () => {
  it("découpe par section et garde le chemin des titres", () => {
    const chunks = chunkDocument(doc("# Tarifs\n\nIntro.\n\n## Plans\n\nTexte plans.\n\n## Remises\n\nTexte remises."), { maxChars: 1000 });

    expect(chunks.map((c) => c.section)).toEqual(["Tarifs", "Tarifs > Plans", "Tarifs > Remises"]);
    expect(chunks[1]).toMatchObject({ id: "t/doc#1", text: "Texte plans." });
  });

  it("recopie le tenant et l'audience sur chaque chunk (sécurité)", () => {
    const chunks = chunkDocument(doc("# A\n\nTexte.\n\n## B\n\nTexte."), { maxChars: 1000 });
    expect(chunks.every((c) => c.tenantId === "t" && c.audience === "internal")).toBe(true);
  });

  it("ne coupe jamais un tableau, même s'il dépasse la taille maximale", () => {
    const chunks = chunkDocument(doc(`## Prix\n\nAvant.\n\n${table}\n\nAprès.`), { maxChars: 20 });

    expect(chunks.map((c) => c.text)).toEqual(["Avant.", table, "Après."]);
  });

  it("regroupe les petits paragraphes d'une même section", () => {
    const chunks = chunkDocument(doc("## S\n\nUn.\n\nDeux.\n\nTrois."), { maxChars: 1000 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe("Un.\n\nDeux.\n\nTrois.");
  });

  it("utilise le titre du document s'il n'y a aucun titre Markdown", () => {
    expect(chunkDocument(doc("Juste du texte."), { maxChars: 1000 })[0]?.section).toBe("Doc");
  });

    it("ne prend pas un # dans un bloc de code pour un titre", () => {
    const code = "```bash\n# installer la CLI\nnpm i -g factura\n```";
    const chunks = chunkDocument(doc(`## Installation\n\n${code}`), { maxChars: 1000 });

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ section: "Installation", text: code });
  });

  it("garde une liste entière, même avec des lignes vides entre les éléments", () => {
    const list = "- Un\n\n- Deux\n\n- Trois";
    expect(chunkDocument(doc(`## S\n\n${list}`), { maxChars: 5 })[0]?.text).toBe(list);
  });
});