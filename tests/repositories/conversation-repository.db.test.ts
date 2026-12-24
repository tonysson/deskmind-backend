import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type NewExchange, PgConversationRepository } from "../../src/repositories/conversation-repository.js";

// 5.9a : l'historique dans PostgreSQL (npm run test:db). Ignoré sans DATABASE_URL.
const databaseUrl = process.env.DATABASE_URL;
const ALICE = { tenantId: "factura", userId: "alice" };

describe.skipIf(!databaseUrl)("PgConversationRepository (5.9a)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let repo: PgConversationRepository;
  let conversationId: string;

  const exchange = (question: string): NewExchange => ({
    id: randomUUID(), conversationId, title: question, question, understoodAs: null, scope: "all", answered: true, answer: "39 €", citations: [{ chunkId: "a#0" }], model: "m",
  });

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    conversationId = randomUUID();
    client = await pool.connect();
    await client.query("BEGIN"); // annulée à la fin : ta base reste intacte
    repo = new PgConversationRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  it("crée la conversation au 1er échange, la continue ensuite (même titre), dans l'ordre", async () => {
    await repo.append(ALICE, exchange("Combien coûte le Pro ?"));
    await repo.append(ALICE, exchange("Et en annuel ?"));

    const conversations = await client.query("SELECT title FROM conversations WHERE id = $1", [conversationId]);
    const exchanges = await client.query("SELECT question, citations FROM conversation_exchanges WHERE conversation_id = $1 ORDER BY created_at", [conversationId]);
    expect(conversations.rows).toEqual([{ title: "Combien coûte le Pro ?" }]);
    expect(exchanges.rows.map((r) => r.question)).toEqual(["Combien coûte le Pro ?", "Et en annuel ?"]);
    expect(exchanges.rows[0].citations).toEqual([{ chunkId: "a#0" }]);
  });

  it("belongsTo : seulement le même utilisateur du même tenant", async () => {
    await repo.append(ALICE, exchange("Q"));
    expect(await repo.belongsTo(conversationId, ALICE)).toBe(true);
    expect(await repo.belongsTo(conversationId, { ...ALICE, userId: "bruno" })).toBe(false);
    expect(await repo.belongsTo(conversationId, { ...ALICE, tenantId: "stocky" })).toBe(false);
  });

  it("append refuse d'écrire dans la conversation d'un autre, même sans belongsTo avant", async () => {
    await repo.append(ALICE, exchange("Q"));
    await expect(repo.append({ ...ALICE, userId: "bruno" }, exchange("intrus"))).rejects.toThrow("autre utilisateur");
    const { rowCount } = await client.query("SELECT 1 FROM conversation_exchanges WHERE conversation_id = $1", [conversationId]);
    expect(rowCount).toBe(1);
  });

  it("delete : pas pour un autre utilisateur ni un autre tenant ; pour Alice, la conversation ET ses échanges", async () => {
    await repo.append(ALICE, exchange("Q"));
    expect(await repo.delete(conversationId, { ...ALICE, userId: "bruno" })).toBe(false);
    expect(await repo.delete(conversationId, { ...ALICE, tenantId: "stocky" })).toBe(false);
    expect(await repo.belongsTo(conversationId, ALICE)).toBe(true);

    expect(await repo.delete(conversationId, ALICE)).toBe(true);
    const { rowCount } = await client.query("SELECT 1 FROM conversation_exchanges WHERE conversation_id = $1", [conversationId]);
    expect(rowCount).toBe(0);
  });

  it("recent : les 3 derniers, du plus ancien au plus récent ; « public » ne relit que le public", async () => {
    for (const q of ["Q1", "Q2", "Q3", "Q4"]) {
      await repo.append(ALICE, { ...exchange(q), scope: q === "Q3" ? "public" : "all" });
    }
    const all = await repo.recent(conversationId, { scope: "all", limit: 3 });
    expect(all).toEqual(["Q2", "Q3", "Q4"].map((question) => ({ question, answer: "39 €" })));
    expect((await repo.recent(conversationId, { scope: "public", limit: 3 })).map((e) => e.question)).toEqual(["Q3"]);
  });

  it("listByOwner : page par page, sans trou ni doublon, même à la MÊME date ; rien des autres", async () => {
    const owner = { tenantId: `test-${randomUUID()}`, userId: "alice" };
    for (let i = 0; i < 5; i++) {
      conversationId = randomUUID();
      await repo.append(owner, exchange(`Q${i}`)); // now() est figé dans une transaction : 5 dates identiques
    }
    conversationId = randomUUID();
    await repo.append({ ...owner, userId: "bruno" }, exchange("secret de Bruno"));

    const seen: string[] = [];
    let after = null;
    do {
      const page = await repo.listByOwner(owner, { limit: 2, after });
      seen.push(...page.items.map((c) => c.title));
      after = page.nextKey;
    } while (after);

    expect(seen.sort()).toEqual(["Q0", "Q1", "Q2", "Q3", "Q4"]);
  });

  it("listExchanges : le dernier d'abord, puis la suite", async () => {
    for (const q of ["Q1", "Q2", "Q3"]) await repo.append(ALICE, exchange(q));
    const page1 = await repo.listExchanges(conversationId, { limit: 2, after: null });
    const page2 = await repo.listExchanges(conversationId, { limit: 2, after: page1.nextKey });

    expect(page1.items.map((e) => e.question)).toEqual(["Q3", "Q2"]);
    expect(page2).toMatchObject({ items: [{ question: "Q1", citations: [{ chunkId: "a#0" }] }], nextKey: null });
  });

  it("feedback : un seul avis par réponse, le dernier gagne ; pas chez un autre ; il part avec la conversation", async () => {
    const e = exchange("Q");
    await repo.append(ALICE, e);
    const target = { conversationId, exchangeId: e.id };
    const down = { rating: "down", reason: "incomplete", comment: "Il manque l'annuel" } as const;
    const read = async () => (await repo.listExchanges(conversationId, { limit: 1, after: null })).items[0]?.feedback;

    expect(await read()).toBeNull();
    expect(await repo.saveFeedback(target, { ...ALICE, userId: "bruno" }, down)).toBe(false);
    expect(await repo.saveFeedback({ ...target, conversationId: randomUUID() }, ALICE, down)).toBe(false);
    expect(await repo.saveFeedback(target, ALICE, { rating: "up", reason: null, comment: null })).toBe(true);
    expect(await repo.saveFeedback(target, ALICE, down)).toBe(true);
    await repo.deleteFeedback(target, { ...ALICE, tenantId: "stocky" }); // sans effet
    expect(await read()).toEqual(down);

    await repo.deleteFeedback(target, ALICE);
    expect(await read()).toBeNull();

    await repo.saveFeedback(target, ALICE, down);
    await repo.delete(conversationId, ALICE);
    expect((await client.query("SELECT 1 FROM exchange_feedback WHERE exchange_id = $1", [e.id])).rowCount).toBe(0);
  });

  it("deleteInactive(30) : 31 jours sans message → supprimée ; 29 jours → gardée ; vieille mais active → gardée", async () => {
    const add = async (lastMessage: string) => {
      conversationId = randomUUID();
      await repo.append(ALICE, exchange("Q"));
      await client.query(
        "UPDATE conversations SET created_at = now() - interval '200 days', last_message_at = now() - $2::interval WHERE id = $1",
        [conversationId, lastMessage],
      );
      return conversationId;
    };
    const old = await add("31 days");
    const recent = await add("29 days");
    const active = await add("1 minute");

    expect(await repo.deleteInactive(30)).toBeGreaterThanOrEqual(1);

    const { rows } = await client.query("SELECT id FROM conversations WHERE id = ANY($1::uuid[])", [[old, recent, active]]);
    expect(rows.map((r) => r.id).sort()).toEqual([recent, active].sort());
  });
});