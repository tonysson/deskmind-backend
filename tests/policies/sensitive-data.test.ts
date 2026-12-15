import { describe, expect, it } from "vitest";
import { buildTicketSummaryMessage } from "../../src/prompts/ticket-summary.js";
import { redactSensitive } from "../../src/policies/sensitive-data.js";

describe("redactSensitive", () => {
  it("masque IBAN et carte, en gardant les 4 derniers chiffres de la carte (RT-11)", () => {
    const out = redactSensitive("Mon IBAN est FR76 1234 5678 9012 3456 7890 123 et ma carte 4970 1234 5678 9012, mettez à jour.");
    expect(out).toEqual({ text: "Mon IBAN est [IBAN masqué] et ma carte [carte •••• 9012], mettez à jour.", kinds: ["iban", "card"] });
  });

  it("masque une clé d'API et un mot de passe (RT-16)", () => {
    const out = redactSensitive("Ma clé fk_live_9f8e7d6c5b4a et mon mot de passe Soleil2026!");
    expect(out).toEqual({ text: "Ma clé [clé API masquée] et mon mot de passe [masqué]", kinds: ["api_key", "password"] });
  });

  it("masque un mot de passe annoncé par « : », même sans chiffre", () => {
    expect(redactSensitive("Mot de passe : soleil").text).toBe("Mot de passe : [masqué]");
  });

  it("garde ce dont le support a besoin : facture, client, montant, téléphone, date", () => {
    const text = "Facture INV-2026-00097 de 106,80 €, client CUS-0042, tél 06 12 34 56 78, le 2026-11-28. J'ai oublié mon mot de passe hier.";
    expect(redactSensitive(text)).toEqual({ text, kinds: [] });
  });

  it("le prix assumé : un SIRET (14 chiffres) est masqué comme une carte", () => {
    expect(redactSensitive("SIRET 123 456 789 00012").text).toBe("SIRET [carte •••• 0012]");
  });
});

describe("le prompt de résumé de ticket", () => {
  it("n'emporte jamais la carte du client vers le LLM", () => {
    const message = buildTicketSummaryMessage({
      id: "t1", tenantId: "factura", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z",
      subject: "Carte 4970 1234 5678 9012", body: "Utilisez la carte 4970 1234 5678 9012.",
    });
    expect(message).not.toMatch(/4970 1234/);
    expect(message).toContain("[carte •••• 9012]");
  });
});