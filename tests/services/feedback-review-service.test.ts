import { describe, expect, it } from "vitest";
import type { AuthContext } from "../../src/auth/auth-context.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../src/errors.js";
import type { KeysetQuery } from "../../src/repositories/conversation-repository.js";
import type { FeedbackRepository } from "../../src/repositories/feedback-repository.js";
import { FeedbackReviewService } from "../../src/services/feedback-review-service.js";

const admin: AuthContext = { tenantId: "factura", userId: "admin-1", role: "admin" };
const agent: AuthContext = { ...admin, userId: "agent-1", role: "agent" };
const ID = "0b0f3c52-7a53-4c34-9d8e-0d8b0f1c2d3e";

class MemoryFeedback implements FeedbackRepository {
  readonly calls: unknown[] = [];
  async listToReview(tenantId: string, query: KeysetQuery) {
    this.calls.push({ tenantId, ...query });
    return { items: [], nextKey: { sortKey: "2026-12-24 04:00:00.000123+00", id: ID } };
  }
  async markReviewed(exchangeId: string, tenantId: string) {
    this.calls.push({ exchangeId, tenantId });
    return exchangeId === ID;
  }
}

describe("FeedbackReviewService (5.9d-3)", () => {
  it("un agent → refusé, et la base n'est même pas interrogée", async () => {
    const repo = new MemoryFeedback();
    const service = new FeedbackReviewService(repo);
    await expect(service.list(agent, { limit: 20 })).rejects.toThrow(ForbiddenError);
    await expect(service.markReviewed(agent, ID)).rejects.toThrow(ForbiddenError);
    expect(repo.calls).toEqual([]);
  });

  it("un admin : le tenant vient de SON jeton, et le curseur renvoyé donne la suite", async () => {
    const repo = new MemoryFeedback();
    const service = new FeedbackReviewService(repo);
    const page = await service.list(admin, { limit: 20 });
    await service.list(admin, { limit: 20, after: page.nextCursor ?? undefined });
    expect(repo.calls).toEqual([
      { tenantId: "factura", limit: 20, after: null },
      { tenantId: "factura", limit: 20, after: { sortKey: "2026-12-24 04:00:00.000123+00", id: ID } },
    ]);
    await expect(service.list(admin, { limit: 20, after: "abc" })).rejects.toThrow(ValidationError);
  });

  it("marquer comme traité : introuvable → 404", async () => {
    const service = new FeedbackReviewService(new MemoryFeedback());
    await expect(service.markReviewed(admin, ID)).resolves.toBeUndefined();
    await expect(service.markReviewed(admin, "autre")).rejects.toThrow(NotFoundError);
  });
});