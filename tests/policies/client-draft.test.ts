import { describe, expect, it } from "vitest";
import { removeDraftReferences } from "../../src/policies/client-draft.js";

describe("removeDraftReferences (9.2d)", () => {
  it("retire une ou plusieurs références du brouillon, pas de l'analyse", () => {
    expect(removeDraftReferences("**Analyse** ok [factura/cgv#4]\n**Brouillon pour le client**\nBonjour [factura/cgv#4], voici [factura/a-b#1, factura/faq] la suite.")).toBe(
      "**Analyse** ok [factura/cgv#4]\n**Brouillon pour le client**\nBonjour, voici la suite.",
    );
  });

  it("garde les liens, les crochets ordinaires, et une réponse sans brouillon", () => {
    const draft = "Brouillon pour le client : [aide/pdf](https://factura.example/a) [à compléter] [carte •••• 9012]";
    expect(removeDraftReferences(draft)).toBe(draft);
    expect(removeDraftReferences("Voir [factura/cgv#4]")).toBe("Voir [factura/cgv#4]");
  });
});