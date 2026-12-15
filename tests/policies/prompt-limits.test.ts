import { describe, expect, it } from "vitest";
import { PROMPT_INPUT_LIMITS, clipForPrompt } from "../../src/policies/prompt-limits.js";
import { buildTicketSummaryMessage } from "../../src/prompts/ticket-summary.js";
import type { Ticket } from "../../src/types/ticket.js";

const ticket = (body: string): Ticket => ({
  id: "t1", tenantId: "factura", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z", subject: "Aide", body,
});

describe("clipForPrompt", () => {
  it("ne touche pas un texte assez court", () => {
    expect(clipForPrompt("Bonjour", 100)).toEqual({ text: "Bonjour", clipped: false, originalLength: 7 });
  });

  it("garde le début, coupe sur un espace et le DIT au modèle", () => {
    const out = clipForPrompt("mot ".repeat(1000), 100);
    expect(out.clipped).toBe(true);
    expect(out.originalLength).toBe(4000);
    expect(out.text).toMatch(/^(mot ){24}mot\n\[… texte tronqué : 99 caractères gardés sur 4000\]$/);
  });
});

describe("le prompt de résumé de ticket", () => {
  it("borne un ticket de 200 000 caractères", () => {
    const message = buildTicketSummaryMessage(ticket("bla ".repeat(50_000)));
    expect(message.length).toBeLessThan(PROMPT_INPUT_LIMITS.ticketBody + 500);
    expect(message).toContain("[… texte tronqué");
  });

  it("masque PUIS coupe : une carte à la frontière ne part jamais en clair", () => {
    // La carte commence 10 caractères avant la limite : couper d'abord laisserait « 4970 1234 » en clair.
    const body = `${"a".repeat(PROMPT_INPUT_LIMITS.ticketBody - 10)}4970 1234 5678 9012 fin`;
    const message = buildTicketSummaryMessage(ticket(body));
    expect(message).not.toMatch(/4970/);
  });
});