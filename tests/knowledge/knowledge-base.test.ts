import { describe, expect, it } from "vitest";
import { loadKnowledgeBase } from "../../src/knowledge/load-knowledge-base.js";
import { parseKnowledgeDocument } from "../../src/knowledge/parse-document.js";
import { InMemoryKnowledgeRepository } from "../../src/repositories/knowledge-repository.js";

const header = (audience: string) =>
  `---\nid: t/doc\ntenant: t\ntitle: Titre\nproduct: core\nversion: v4\naudience: ${audience}\nlang: fr\nupdated_at: 2026-09-15\n---\n`;

describe("parseKnowledgeDocument", () => {
  it("sépare l'en-tête du contenu", () => {
    const doc = parseKnowledgeDocument(`${header("public")}\n# Titre\n\nTexte.`, "doc.md");
    expect(doc).toMatchObject({ id: "t/doc", tenantId: "t", audience: "public", updatedAt: "2026-09-15" });
    expect(doc.content).toBe("# Titre\n\nTexte.");
  });

  it("accepte les fins de ligne Windows (CRLF)", () => {
    const raw = `${header("public")}# Titre`.replaceAll("\n", "\r\n");
    expect(parseKnowledgeDocument(raw, "doc.md").title).toBe("Titre");
  });

  it("refuse un en-tête invalide", () => {
    expect(() => parseKnowledgeDocument(`${header("secret")}Texte`, "doc.md")).toThrow(/doc\.md : en-tête invalide/);
    expect(() => parseKnowledgeDocument("# Pas d'en-tête", "doc.md")).toThrow(/manquant/);
  });
});

describe("la vraie base de connaissances", () => {
  it("se charge entièrement", async () => {
    const docs = await loadKnowledgeBase("data/kb");
        expect(docs).toHaveLength(31); // 26 Factura (dont 2 sources communautaires, 3.7) + 5 Stocky (les PDF viendront plus tard)
  });

  it("isole les tenants et masque les documents internes au public", async () => {
    const repo = new InMemoryKnowledgeRepository(await loadKnowledgeBase("data/kb"));

    const publicFactura = await repo.list("factura", ["public"]);
    expect(publicFactura.every((d) => d.tenantId === "factura" && d.audience === "public")).toBe(true);

    const allFactura = await repo.list("factura", ["public", "internal"]);
    expect(allFactura.length).toBeGreaterThan(publicFactura.length);

    expect(await repo.list("tenant-inconnu", ["public", "internal"])).toEqual([]);
  });
});