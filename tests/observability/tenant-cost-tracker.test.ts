import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../../src/observability/logger.js";
import { runWithContext } from "../../src/observability/request-context.js";
import { TenantCostTracker } from "../../src/observability/tenant-cost-tracker.js";

function setup(add = vi.fn(async () => {})) {
  const logger = { warn: vi.fn(), error: vi.fn() };
  return { add, logger, tracker: new TenantCostTracker({ add }, logger as unknown as Logger) };
}

describe("TenantCostTracker (7.5a)", () => {
  it("range la dépense sur le client de la requête en cours", () => {
    const { add, tracker } = setup();
    runWithContext({ requestId: "r1", tenantId: "factura" }, () => tracker.track("llm", 0.001));
    runWithContext({ requestId: "r2", tenantId: "stocky" }, () => tracker.track("rerank", 0.002));
    expect(add.mock.calls).toEqual([["factura", "llm", 0.001], ["stocky", "rerank", 0.002]]);
  });

  it("n'écrit rien hors requête, ni pour un appel gratuit", () => {
    const { add, tracker } = setup();
    tracker.track("llm", 0.001);
    runWithContext({ requestId: "r1", tenantId: "factura" }, () => tracker.track("llm", 0));
    expect(add).not.toHaveBeenCalled();
  });

  it("un prix inconnu n'est pas compté 0 $ en silence", () => {
    const { add, logger, tracker } = setup();
    runWithContext({ requestId: "r1", tenantId: "factura" }, () => tracker.track("llm", undefined));
    expect(add).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "cost.unknown_price", tenantId: "factura" }), expect.any(String));
  });

  it("base en panne : la requête du client continue, l'erreur est dans les logs", async () => {
    const { logger, tracker } = setup(vi.fn(async () => Promise.reject(new Error("base éteinte"))));
    runWithContext({ requestId: "r1", tenantId: "factura" }, () => expect(() => tracker.track("llm", 0.001)).not.toThrow());
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "cost.not_saved", costUsd: 0.001 }), expect.any(String)));
  });
});