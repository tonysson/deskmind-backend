import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PgApprovalRequestRepository } from "../../src/repositories/approval-request-repository.js";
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
    expect(await repo.list("factura")).toHaveLength(1);
  });

  it("isolation : un autre tenant ne voit pas la demande", async () => {
    const { request } = await repo.create(ag01());
    expect(await repo.findById("acme", request.id)).toBeNull();
    expect(await repo.list("acme")).toEqual([]);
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
    expect(await repo.list("factura", { status: "pending" })).toHaveLength(1);
  });

  it("un id qui n'est pas un uuid donne null, pas une erreur SQL", async () => {
    expect(await repo.findById("factura", "pas-un-uuid")).toBeNull();
  });

  it("la base refuse une incohérence, même si le code se trompe", async () => {
    await expect(
      client.query("INSERT INTO approval_requests (tenant_id, ticket_id, customer_id, kind, invoice_id, reason, amount_ht_cents, vat_cents, amount_ttc_cents, rule, explanation, required_level, requested_by, status) VALUES ('factura','f1','C','refund','I','double_charge',1,0,1,'r','e','agent','a','approved')"),
    ).rejects.toThrow(/approval_requests_decision_consistent/);
  });

    it("après une APPROBATION, pas de 2e demande pour la même facture (pas de double remboursement)", async () => {
    const { request } = await repo.create(ag01());
    await repo.decide("factura", request.id, { status: "approved", decidedBy: "lead-1" });

    const again = await repo.create(ag01());

    expect(again).toMatchObject({ created: false, request: { id: request.id, status: "approved" } });
    expect(await repo.list("factura")).toHaveLength(1);
  });
});