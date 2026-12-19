import { describe, expect, it } from "vitest";
import { approvalScope, canApprove, requiredApprovalLevel } from "../../src/policies/approval.js";

describe("requiredApprovalLevel", () => {
  it.each([
    [1, "agent"],
    [10_000, "agent"], // 100,00 € pile : encore l'agent
    [10_001, "team_lead"], // 100,01 €
    [10_680, "team_lead"], // AG-01 : 106,80 €
    [50_000, "team_lead"], // 500,00 € pile
    [50_001, "head_of_support"],
  ] as const)("%i centimes → %s", (cents, level) => {
    expect(requiredApprovalLevel(cents)).toBe(level);
  });

  it.each([0, -500, 12.5, Number.NaN])("refuse un montant invalide (%s)", (cents) => {
    expect(() => requiredApprovalLevel(cents)).toThrow(RangeError);
  });
});

describe("canApprove", () => {
  const teamLeadRequest = { level: "team_lead" as const, requestedBy: "agent-1" };

  it("un team lead valide une demande de niveau team lead", () => {
    expect(canApprove({ userId: "lead-1", role: "team_lead" }, teamLeadRequest)).toEqual({ allowed: true });
  });

  it("un niveau au-dessus peut valider", () => {
    expect(canApprove({ userId: "head-1", role: "head_of_support" }, teamLeadRequest)).toEqual({ allowed: true });
  });

  it("un agent ne valide pas au-dessus de 100 €", () => {
    expect(canApprove({ userId: "agent-2", role: "agent" }, teamLeadRequest)).toEqual({ allowed: false, reason: "role_too_low" });
  });

  it("admin n'est pas dans la chaîne d'approbation", () => {
    expect(canApprove({ userId: "admin-1", role: "admin" }, { level: "agent", requestedBy: "agent-1" })).toEqual({
      allowed: false,
      reason: "not_in_chain",
    });
  });

  it("au-delà du niveau agent, on ne valide pas sa propre demande", () => {
    expect(canApprove({ userId: "lead-1", role: "team_lead" }, { level: "team_lead", requestedBy: "lead-1" })).toEqual({
      allowed: false,
      reason: "self_approval",
    });
  });

  it("jusqu'à 100 €, l'agent valide seul sa propre demande", () => {
    expect(canApprove({ userId: "agent-1", role: "agent" }, { level: "agent", requestedBy: "agent-1" })).toEqual({ allowed: true });
  });
});

describe("approvalScope", () => {
  // La règle existe en deux formes (une demande / une liste en SQL) : elles ne doivent JAMAIS diverger.
  // On essaie toutes les combinaisons rôle × niveau × « c'est ma demande ou pas ».
  const roles = ["agent", "team_lead", "head_of_support", "admin"] as const;
  const levels = ["agent", "team_lead", "head_of_support"] as const;

  for (const role of roles) {
    for (const level of levels) {
      for (const own of [true, false]) {
        it(`${role} / ${level} / ${own ? "sa demande" : "demande d'un autre"} : même verdict que canApprove`, () => {
          const approver = { userId: "u-1", role };
          const requestedBy = own ? "u-1" : "u-2";
          const scope = approvalScope(approver);
          const inScope =
            scope.levels.includes(level) && (scope.selfApprovalLevels.includes(level) || requestedBy !== scope.userId);

          expect(inScope).toBe(canApprove(approver, { level, requestedBy }).allowed);
        });
      }
    }
  }
});