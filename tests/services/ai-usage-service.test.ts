import { describe, expect, it } from "vitest";
import type { Role } from "../../src/auth/auth-context.js";
import { ForbiddenError } from "../../src/errors.js";
import type { AiCostLine } from "../../src/repositories/ai-cost-repository.js";
import { AiUsageService } from "../../src/services/ai-usage-service.js";

const auth = (role: Role) => ({ tenantId: "factura", userId: "u1", role });

function setup(lines: AiCostLine[], spentUsd = 0, budgetUsd: number | null = 50) {
  const asked: string[] = [];
  const service = new AiUsageService(
    { currentMonthLines: async (tenantId) => (asked.push(tenantId), { month: "2026-12", lines }) },
    { currentMonth: async (tenantId) => (asked.push(tenantId), { spentUsd, budgetUsd }) },
  );
  return { service, asked };
}

describe("AiUsageService (7.6)", () => {
  it("additionne par service (le plus cher d'abord) et par jour, pour le client du jeton", async () => {
    const { service, asked } = setup(
      [
        { day: "2026-12-25", service: "llm", calls: 2, costUsd: 0.25 },
        { day: "2026-12-26", service: "llm", calls: 3, costUsd: 0.5 },
        { day: "2026-12-26", service: "rerank", calls: 1, costUsd: 2 },
      ],
      2.75,
    );

    expect(await service.currentMonth(auth("admin"))).toEqual({
      month: "2026-12",
      spentUsd: 2.75,
      budgetUsd: 50,
      limitUsd: 150,
      services: [
        { service: "rerank", calls: 1, costUsd: 2 },
        { service: "llm", calls: 5, costUsd: 0.75 },
      ],
      days: [
        { day: "2026-12-25", costUsd: 0.25, byService: { llm: 0.25 } },
        { day: "2026-12-26", costUsd: 2.5, byService: { llm: 0.5, rerank: 2 } },
      ],
    });
    expect(asked).toEqual(["factura", "factura"]);
  });

  it("sans budget enregistré : les mêmes limites par défaut que le blocage (20 $ et 60 $)", async () => {
    expect(await setup([], 0, null).service.currentMonth(auth("admin"))).toMatchObject({ budgetUsd: 20, limitUsd: 60 });
  });

  it("un agent reçoit un refus, sans aucune lecture en base", async () => {
    const { service, asked } = setup([]);
    await expect(service.currentMonth(auth("agent"))).rejects.toThrow(ForbiddenError);
    expect(asked).toEqual([]);
  });
});