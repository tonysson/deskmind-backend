import { describe, expect, it } from "vitest";
import { parseRetentionDays } from "../../src/jobs/conversation-cleanup.js";

describe("CONVERSATION_RETENTION_DAYS (5.9a-2)", () => {
  it("absent → 30 jours ; sinon la valeur donnée", () => {
    expect(parseRetentionDays(undefined)).toBe(30);
    expect(parseRetentionDays("60")).toBe(60);
  });

  // "" compte : Number("") vaut 0, donc « tout supprimer » si on ne vérifiait pas.
  it.each(["0", "", "-5", "30j", "1.5"])("« %s » → erreur, jamais une suppression surprise", (value) => {
    expect(() => parseRetentionDays(value)).toThrow("CONVERSATION_RETENTION_DAYS");
  });
});