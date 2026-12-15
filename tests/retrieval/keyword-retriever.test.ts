import { describe, expect, it } from "vitest";
import { KeywordRetriever } from "../../src/retrieval/keyword-retriever.js";
import type { SearchFilter } from "../../src/retrieval/retriever.js";
import { tokenize } from "../../src/retrieval/tokenize.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

function chunk(id: string, text: string, overrides: Partial<KnowledgeChunk> = {}): KnowledgeChunk {
  return { id, documentId: id, tenantId: "factura", audience: "public", trust: "trusted", title: "Doc", section: "Doc", text, ...overrides };
}

// Un agent du support de Factura : il voit les documents publics ET internes.
const filter: SearchFilter = { tenantId: "factura", audiences: ["public", "internal"] };

describe("tokenize", () => {
  it("met en minuscules, retire les accents, la ponctuation et les mots vides", () => {
    expect(tokenize("Le SSO est-il facturé sur le plan Pro ?")).toEqual(["sso", "facture", "plan", "pro"]);
  });

  it("garde les codes techniques et les nombres", () => {
    expect(tokenize("Erreur 429 : PDF_RENDER_TIMEOUT")).toEqual(["erreur", "429", "pdf", "render", "timeout"]);
  });
});

describe("KeywordRetriever (BM25)", () => {
  it("classe en premier le chunk qui contient les termes rares de la question", async () => {
    const retriever = new KeywordRetriever([
      chunk("a", "La facture est envoyée par email. La facture est en PDF."),
      chunk("b", "Le SSO SAML est disponible avec Okta et Azure AD."),
      chunk("c", "Une facture peut être annulée par un avoir."),
    ]);

    const results = await retriever.search("configurer le SSO SAML", filter);
    expect(results[0]?.chunk.id).toBe("b");
    expect(results).toHaveLength(1); // a et c ne partagent aucun terme avec la question
  });

  it("trouve un chunk grâce à son titre et à sa section, même si le texte ne contient pas le mot", async () => {
    const retriever = new KeywordRetriever([
      chunk("sso#0", "Fonctionnalité réservée au plan Enterprise.", { title: "SSO SAML et provisionnement SCIM", section: "SSO SAML et provisionnement SCIM" }),
      chunk("tarifs", "Le plan Pro coûte 39 € par mois."),
    ]);

    expect((await retriever.search("Le SSO est-il disponible sur le plan Pro ?", filter))[0]?.chunk.id).toBe("sso#0");
  });

  it("ne renvoie jamais un chunk d'un autre tenant, ni un chunk interne au public", async () => {
    const retriever = new KeywordRetriever([
      chunk("stocky", "Remboursement sous 30 jours.", { tenantId: "stocky" }),
      chunk("interne", "Remboursement exceptionnel : geste commercial.", { audience: "internal" }),
      chunk("public", "Remboursement au prorata."),
    ]);

    const results = await retriever.search("remboursement", { tenantId: "factura", audiences: ["public"] });
    expect(results.map((r) => r.chunk.id)).toEqual(["public"]);
  });

  it("limite le nombre de résultats à k", async () => {
    const retriever = new KeywordRetriever(Array.from({ length: 10 }, (_, i) => chunk(`c${i}`, `facture numéro ${i}`)));
    expect(await retriever.search("facture", filter, 3)).toHaveLength(3);
  });
});