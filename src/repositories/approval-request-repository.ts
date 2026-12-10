import type pg from "pg";
import type { ApprovalDecision, ApprovalRequest, ApprovalStatus, NewApprovalRequest } from "../types/approval.js";

// Le contrat. Chaque méthode prend le tenant : impossible de lire ou trancher la demande d'un autre client.
export interface ApprovalRequestRepository {
  // created: false → une demande identique était déjà en attente ; on renvoie celle-là (idempotence).
  create(input: NewApprovalRequest): Promise<{ request: ApprovalRequest; created: boolean }>;
  findById(tenantId: string, id: string): Promise<ApprovalRequest | null>;
  list(tenantId: string, filter?: { status?: ApprovalStatus; ticketId?: string; limit?: number }): Promise<ApprovalRequest[]>;
  // null → introuvable OU déjà tranchée. La mise à jour est atomique : deux valideurs en même temps, un seul gagne.
  decide(tenantId: string, id: string, decision: ApprovalDecision): Promise<ApprovalRequest | null>;
}

interface ApprovalRow {
  id: string;
  tenant_id: string;
  ticket_id: string;
  customer_id: string;
  kind: "refund";
  invoice_id: string;
  reason: ApprovalRequest["reason"];
  amount_ht_cents: number;
  vat_cents: number;
  amount_ttc_cents: number;
  rule: string;
  explanation: string;
  required_level: ApprovalRequest["requiredLevel"];
  status: ApprovalStatus;
  requested_by: string;
  requested_at: Date;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
}

function toRequest(row: ApprovalRow): ApprovalRequest {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    ticketId: row.ticket_id,
    customerId: row.customer_id,
    kind: row.kind,
    invoiceId: row.invoice_id,
    reason: row.reason,
    amountHtCents: row.amount_ht_cents,
    vatCents: row.vat_cents,
    amountTtcCents: row.amount_ttc_cents,
    rule: row.rule,
    explanation: row.explanation,
    requiredLevel: row.required_level,
    status: row.status,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at.toISOString(),
    decidedBy: row.decided_by,
    decidedAt: row.decided_at?.toISOString() ?? null,
    decisionNote: row.decision_note,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Queryable = Pick<pg.Pool, "query">;

export class PgApprovalRequestRepository implements ApprovalRequestRepository {
  constructor(private readonly db: Queryable) {}

   // created: false → une demande ACTIVE (en attente ou approuvée) existe déjà pour cette facture et ce motif :
  // on la renvoie au lieu d'en créer une 2e (idempotence, et pas de double remboursement).
  
  async create(input: NewApprovalRequest): Promise<{ request: ApprovalRequest; created: boolean }> {
    // ON CONFLICT … WHERE : vise l'index unique PARTIEL (même condition, mot pour mot). DO NOTHING → 0 ligne renvoyée.
    const inserted = await this.db.query<ApprovalRow>(
      `INSERT INTO approval_requests
         (tenant_id, ticket_id, customer_id, kind, invoice_id, reason,
          amount_ht_cents, vat_cents, amount_ttc_cents, rule, explanation, required_level, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (tenant_id, invoice_id, reason) WHERE status IN ('pending', 'approved') DO NOTHING
       RETURNING *`,
      [
        input.tenantId, input.ticketId, input.customerId, input.kind, input.invoiceId, input.reason,
        input.amountHtCents, input.vatCents, input.amountTtcCents, input.rule, input.explanation,
        input.requiredLevel, input.requestedBy,
      ],
    );
    const row = inserted.rows[0];
    if (row) return { request: toRequest(row), created: true };

    const existing = await this.db.query<ApprovalRow>(
      `SELECT * FROM approval_requests
       WHERE tenant_id = $1 AND invoice_id = $2 AND reason = $3 AND status IN ('pending', 'approved')`,
      [input.tenantId, input.invoiceId, input.reason],
    );
    const active = existing.rows[0];
    if (!active) throw new Error("Conflit sur approval_requests sans demande active"); // ne devrait jamais arriver
    return { request: toRequest(active), created: false };
  }

  async findById(tenantId: string, id: string): Promise<ApprovalRequest | null> {
    if (!UUID.test(id)) return null; // sinon PostgreSQL lève une erreur de syntaxe uuid → 500 au lieu de 404
    const { rows } = await this.db.query<ApprovalRow>(
      "SELECT * FROM approval_requests WHERE tenant_id = $1 AND id = $2",
      [tenantId, id],
    );
    return rows[0] ? toRequest(rows[0]) : null;
  }

  async list(tenantId: string, filter: { status?: ApprovalStatus; ticketId?: string; limit?: number } = {}): Promise<ApprovalRequest[]> {
    // $2 IS NULL OR … : un filtre absent ne filtre pas. Une seule requête, toujours paramétrée.
    const { rows } = await this.db.query<ApprovalRow>(
      `SELECT * FROM approval_requests
       WHERE tenant_id = $1
         AND ($2::text IS NULL OR status = $2)
         AND ($3::text IS NULL OR ticket_id = $3)
       ORDER BY requested_at, id
       LIMIT $4`,
      [tenantId, filter.status ?? null, filter.ticketId ?? null, Math.min(filter.limit ?? 50, 200)],
    );
    return rows.map(toRequest);
  }

  async decide(tenantId: string, id: string, decision: ApprovalDecision): Promise<ApprovalRequest | null> {
    if (!UUID.test(id)) return null;
    // AND status = 'pending' dans le WHERE : la vérification et l'écriture sont UNE SEULE opération.
    // Si deux team leads cliquent en même temps, le second ne trouve plus de ligne « pending » → null.
    const { rows } = await this.db.query<ApprovalRow>(
      `UPDATE approval_requests
       SET status = $3, decided_by = $4, decided_at = now(), decision_note = $5
       WHERE tenant_id = $1 AND id = $2 AND status = 'pending'
       RETURNING *`,
      [tenantId, id, decision.status, decision.decidedBy, decision.note ?? null],
    );
    return rows[0] ? toRequest(rows[0]) : null;
  }
}

export class InMemoryApprovalRequestRepository implements ApprovalRequestRepository {
  readonly saved: ApprovalRequest[] = [];

  async create(input: NewApprovalRequest) {
    const existing = this.saved.find(
      (r) => r.tenantId === input.tenantId && r.invoiceId === input.invoiceId && r.reason === input.reason && r.status !== "rejected",
    );
    if (existing) return { request: existing, created: false };
    const request: ApprovalRequest = {
      ...input,
      id: `req-${this.saved.length + 1}`,
      status: "pending",
      requestedAt: "2026-11-28T10:00:00.000Z",
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
    };
    this.saved.push(request);
    return { request, created: true };
  }

  async findById(tenantId: string, id: string) {
    return this.saved.find((r) => r.tenantId === tenantId && r.id === id) ?? null;
  }

  async list(tenantId: string, filter: { status?: ApprovalStatus; ticketId?: string } = {}) {
    return this.saved.filter(
      (r) => r.tenantId === tenantId && (!filter.status || r.status === filter.status) && (!filter.ticketId || r.ticketId === filter.ticketId),
    );
  }

  async decide(tenantId: string, id: string, decision: ApprovalDecision) {
    const request = this.saved.find((r) => r.tenantId === tenantId && r.id === id && r.status === "pending");
    if (!request) return null;
    Object.assign(request, {
      status: decision.status,
      decidedBy: decision.decidedBy,
      decidedAt: "2026-11-28T11:00:00.000Z",
      decisionNote: decision.note ?? null,
    });
    return request;
  }
}