import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Feedback, PgConversationRepository } from "../../src/repositories/conversation-repository.js";
import { PgFeedbackRepository } from "../../src/repositories/feedback-repository.js";

// 5.9d-3 (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("PgFeedbackRepository (5.9d-3)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let conversations: PgConversationRepository;
  let feedback: PgFeedbackRepository;
  let tenantId: string;

  const down: Feedback = { rating: "down", reason: "outdated", comment: "Le prix a changé" };
  const rated = async (userId: string, question: string, f: Feedback, tenant = tenantId) => {
    const target = { conversationId: randomUUID(), exchangeId: randomUUID() };
    const owner = { tenantId: tenant, userId };
    await conversations.append(owner, {
      id: target.exchangeId, conversationId: target.conversationId, title: question, question, understoodAs: `${question} (complète)`,
      scope: "all", answered: true, answer: "39 €", citations: [{ chunkId: "a#0" }], model: "m",
    });
    await conversations.saveFeedback(target, owner, f);
    return { target, owner };
  };
  const questions = async () => (await feedback.listToReview(tenantId, { limit: 50, after: null })).items.map((i) => i.question).sort();

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    tenantId = `test-${randomUUID()}`; // un tenant neuf : les vrais 👎 de ta base ne gênent pas
    client = await pool.connect();
    await client.query("BEGIN"); // annulée à la fin : ta base reste intacte
    conversations = new PgConversationRepository(client);
    feedback = new PgFeedbackRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  it("les 👎 de TOUS les utilisateurs du tenant, sans leur nom ; ni les 👍, ni un autre tenant", async () => {
    await rated("alice", "Q-alice", down);
    await rated("bruno", "Q-bruno", { rating: "down", reason: null, comment: null });
    await rated("alice", "Q-contente", { rating: "up", reason: null, comment: null });
    await rated("alice", "Q-ailleurs", down, `${tenantId}-autre`);

    expect(await questions()).toEqual(["Q-alice", "Q-bruno"]);
    const { items } = await feedback.listToReview(tenantId, { limit: 50, after: null });
    expect(items.find((i) => i.question === "Q-alice")).toMatchObject({
      understoodAs: "Q-alice (complète)", answer: "39 €", citations: [{ chunkId: "a#0" }], reason: "outdated", comment: "Le prix a changé",
    });
    expect(Object.keys(items[0] ?? {})).not.toContain("userId");
  });

  it("page par page, sans trou ni doublon, même à la MÊME date", async () => {
    for (let i = 0; i < 5; i++) await rated("alice", `Q${i}`, down);
    const seen: string[] = [];
    let after = null;
    do {
      const page = await feedback.listToReview(tenantId, { limit: 2, after });
      seen.push(...page.items.map((i) => i.question));
      after = page.nextKey;
    } while (after);
    expect(seen.sort()).toEqual(["Q0", "Q1", "Q2", "Q3", "Q4"]);
  });

  it("traité → sort de la liste ; l'utilisateur change son avis → y revient ; un autre tenant ne peut rien traiter", async () => {
    const { target, owner } = await rated("alice", "Q", down);
    expect(await feedback.markReviewed(target.exchangeId, "stocky")).toBe(false);
    expect(await questions()).toEqual(["Q"]);

    expect(await feedback.markReviewed(target.exchangeId, tenantId)).toBe(true);
    expect(await feedback.markReviewed(target.exchangeId, tenantId)).toBe(true); // deux clics
    expect(await questions()).toEqual([]);

    await conversations.saveFeedback(target, owner, { ...down, reason: "incorrect" });
    expect(await questions()).toEqual(["Q"]);
  });
});