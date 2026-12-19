import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalScope } from "../../src/policies/approval.js";
import { PgApprovalRequestRepository, type ApprovalPageQuery } from "../../src/repositories/approval-request-repository.js";
import type { NewApprovalRequest } from "../../src/types/approval.js";

// Test d'INTÉGRATION (npm run test:db) : vrai PostgreSQL, chaque test dans une transaction annulée.
const databaseUrl = process.env.DATABASE_URL;

// AG-01 : double prélèvement de 106,80 € TTC → niveau team lead.
function ag01(overrides: Partial<NewApprovalRequest> = {}): NewApprovalRequest {
  return {
    tenantId: "factura",
    ticketId: "f1",
    customerId: "CUS-0042",
    kind: "refund",
    invoiceId: "INV-2026-00097",
    reason: "double_charge",
    amountHtCents: 8900,
    vatCents: 1780,
    amountTtcCents: 10680,
    rule: "CGV 7.3",
    explanation: "Doublon de INV-2026-00096",
    requiredLevel: "team_lead",
    requestedBy: "agent-1",
    ...overrides,
  };
}

// 5.2d-2 : une page entière (sans curseur), pour les tests qui veulent « toute la liste ».
const firstPage = (filter: Partial<ApprovalPageQuery> = {}): ApprovalPageQuery => ({ limit: 100, cursor: null, ...filter });

describe.skipIf(!databaseUrl)("PgApprovalRequestRepository (PostgreSQL réel)", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let repo: PgApprovalRequestRepository;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("DELETE FROM approval_requests");
    repo = new PgApprovalRequestRepository(client);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
  });

  it("crée une demande en attente, sans décision", async () => {
    const { request, created } = await repo.create(ag01());
    expect(created).toBe(true);
    expect(request).toMatchObject({ status: "pending", amountTtcCents: 10680, requiredLevel: "team_lead", decidedBy: null });
    expect(request.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("idempotent : la même demande en attente n'est pas créée deux fois", async () => {
    const first = await repo.create(ag01());
    const second = await repo.create(ag01());
    expect(second.created).toBe(false);
    expect(second.request.id).toBe(first.request.id);
    expect((await repo.listPage("factura", firstPage())).items).toHaveLength(1);
  });

  it("isolation : un autre tenant ne voit pas la demande", async () => {
    const { request } = await repo.create(ag01());
    expect(await repo.findById("acme", request.id)).toBeNull();
    expect((await repo.listPage("acme", firstPage())).items).toEqual([]);
    expect(await repo.decide("acme", request.id, { status: "approved", decidedBy: "pirate" })).toBeNull();
  });

  it("une demande ne se tranche qu'une fois", async () => {
    const { request } = await repo.create(ag01());
    const approved = await repo.decide("factura", request.id, { status: "approved", decidedBy: "lead-1", note: "OK doublon" });
    expect(approved).toMatchObject({ status: "approved", decidedBy: "lead-1", decisionNote: "OK doublon" });
    expect(approved?.decidedAt).not.toBeNull();

    const again = await repo.decide("factura", request.id, { status: "rejected", decidedBy: "lead-2" });
    expect(again).toBeNull();
    expect((await repo.findById("factura", request.id))?.status).toBe("approved");
  });

  it("après un refus, on peut redemander", async () => {
    const { request } = await repo.create(ag01());
    await repo.decide("factura", request.id, { status: "rejected", decidedBy: "lead-1" });
    const retry = await repo.create(ag01());
    expect(retry.created).toBe(true);
    expect((await repo.listPage("factura", firstPage({ status: "pending" }))).items).toHaveLength(1);
  });

  it("après une APPROBATION, pas de 2e demande pour la même facture (pas de double remboursement)", async () => {
    const { request } = await repo.create(ag01());
    await repo.decide("factura", request.id, { status: "approved", decidedBy: "lead-1" });

    const again = await repo.create(ag01());

    expect(again).toMatchObject({ created: false, request: { id: request.id, status: "approved" } });
    expect((await repo.listPage("factura", firstPage())).items).toHaveLength(1);
  });

  it("un id qui n'est pas un uuid donne null, pas une erreur SQL", async () => {
    expect(await repo.findById("factura", "pas-un-uuid")).toBeNull();
  });

  it("la base refuse une incohérence, même si le code se trompe", async () => {
    await expect(
      client.query("INSERT INTO approval_requests (tenant_id, ticket_id, customer_id, kind, invoice_id, reason, amount_ht_cents, vat_cents, amount_ttc_cents, rule, explanation, required_level, requested_by, status) VALUES ('factura','f1','C','refund','I','double_charge',1,0,1,'r','e','agent','a','approved')"),
    ).rejects.toThrow(/approval_requests_decision_consistent/);
  });

  describe("5.2d-2 : pagination", () => {
    // 5 demandes en attente, créées dans l'ordre (requested_at fixé pour être sûr de l'ordre).
    async function seedQueue(count: number) {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const { request } = await repo.create(ag01({ invoiceId: `INV-${i}` }));
        await client.query("UPDATE approval_requests SET requested_at = $2 WHERE id = $1", [request.id, `2026-12-01T10:0${i}:00.123456Z`]);
        ids.push(request.id);
      }
      return ids;
    }

    it("la file d'attente : les plus anciennes d'abord, Suivant puis Précédent retrouve la même page", async () => {
      const ids = await seedQueue(5);

      const p1 = await repo.listPage("factura", { limit: 2, cursor: null, status: "pending" });
      expect(p1.items.map((r) => r.id)).toEqual(ids.slice(0, 2));
      expect(p1).toMatchObject({ total: 5, offset: 0, prevKey: null });

      const p2 = await repo.listPage("factura", { limit: 2, cursor: { key: p1.nextKey!, direction: "after" }, status: "pending" });
      expect(p2.items.map((r) => r.id)).toEqual(ids.slice(2, 4));
      expect(p2.offset).toBe(2);

      const back = await repo.listPage("factura", { limit: 2, cursor: { key: p2.prevKey!, direction: "before" }, status: "pending" });
      expect(back.items.map((r) => r.id)).toEqual(ids.slice(0, 2));
      expect(back.prevKey).toBeNull(); // on est revenu au début

      const p3 = await repo.listPage("factura", { limit: 2, cursor: { key: p2.nextKey!, direction: "after" }, status: "pending" });
      expect(p3.items.map((r) => r.id)).toEqual(ids.slice(4));
      expect(p3.nextKey).toBeNull();
    });

    it("Précédent jusqu'au début renvoie une page 1 PLEINE, même si une demande a été traitée entretemps", async () => {
      const ids = await seedQueue(5);
      const p1 = await repo.listPage("factura", { limit: 2, cursor: null, status: "pending" });
      const p2 = await repo.listPage("factura", { limit: 2, cursor: { key: p1.nextKey!, direction: "after" }, status: "pending" });
      await repo.decide("factura", ids[0]!, { status: "approved", decidedBy: "lead-1" }); // la 1re sort de la file

      const back = await repo.listPage("factura", { limit: 2, cursor: { key: p2.prevKey!, direction: "before" }, status: "pending" });

      // Sans la règle, on n'aurait que ids[1] (« 1–1 sur 4 »). Avec : la vraie page 1.
      expect(back.items.map((r) => r.id)).toEqual([ids[1], ids[2]]);
      expect(back).toMatchObject({ prevKey: null, offset: 0, total: 4 });
    });

    it("l'historique : les dernières décisions d'abord", async () => {
      const ids = await seedQueue(3);
      // Dans une transaction, now() ne bouge pas : on fixe nous-mêmes l'heure de chaque décision.
      for (const [minute, id] of [ids[1], ids[0], ids[2]].entries()) {
        await repo.decide("factura", id!, { status: "approved", decidedBy: "lead-1" });
        await client.query("UPDATE approval_requests SET decided_at = $2 WHERE id = $1", [id, `2026-12-02T10:0${minute}:00Z`]);
      }

      const page = await repo.listPage("factura", firstPage({ status: "approved" }));

      expect(page.items.map((r) => r.id)).toEqual([ids[2], ids[0], ids[1]]);
    });

    it("un curseur fabriqué (id qui n'est pas un uuid) donne une page vide, pas une erreur SQL", async () => {
      await seedQueue(1);
      const page = await repo.listPage("factura", { limit: 2, cursor: { key: { sortKey: "2026-12-01 10:00:00+00", id: "pirate" }, direction: "after" } });
      expect(page).toMatchObject({ items: [], total: 0 });
    });

    it("countDecidable compte exactement les demandes que canApprove autoriserait", async () => {
      await repo.create(ag01({ invoiceId: "A", requiredLevel: "agent", amountTtcCents: 5000 }));
      await repo.create(ag01({ invoiceId: "B", requiredLevel: "team_lead" }));
      await repo.create(ag01({ invoiceId: "C", requiredLevel: "team_lead", requestedBy: "lead-1" })); // la sienne : quatre yeux
      await repo.create(ag01({ invoiceId: "D", requiredLevel: "head_of_support", amountTtcCents: 60000 }));

      expect(await repo.countDecidable("factura", approvalScope({ userId: "agent-2", role: "agent" }))).toBe(1); // A
      expect(await repo.countDecidable("factura", approvalScope({ userId: "lead-1", role: "team_lead" }))).toBe(2); // A, B
      expect(await repo.countDecidable("factura", approvalScope({ userId: "head-1", role: "head_of_support" }))).toBe(4);
      expect(await repo.countDecidable("factura", approvalScope({ userId: "admin-1", role: "admin" }))).toBe(0);
      expect(await repo.countDecidable("acme", approvalScope({ userId: "head-1", role: "head_of_support" }))).toBe(0);
    });
  });
});