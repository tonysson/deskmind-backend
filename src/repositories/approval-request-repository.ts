import type pg from "pg";
import type {
  ApprovalDecision,
  ApprovalListFilter,
  ApprovalRequest,
  ApprovalScope,
  ApprovalStatus,
  NewApprovalRequest,
} from "../types/approval.js";
import type { PageDirection, PageKey } from "../types/page.js";

// 5.2d-2 : une page de demandes (même principe que les documents en 5.2d/5.2e : curseur dans les deux sens).
export interface ApprovalPageQuery extends ApprovalListFilter {
  limit: number;
  cursor: { key: PageKey; direction: PageDirection } | null; // null = première page
}

export interface ApprovalPage {
  items: ApprovalRequest[];
  nextKey: PageKey | null;
  prevKey: PageKey | null;
  total: number; // demandes qui correspondent au filtre (« sur 42 »)
  offset: number; // combien sont AVANT cette page (« Affichage de 11-20 »)
}

// Chaque liste a SON ordre, parce qu'elle répond à une question différente :
//   - en attente : la FILE, les plus anciennes d'abord (premier arrivé, premier servi) ;
//   - approuvées / refusées : l'HISTORIQUE, les dernières décisions d'abord ;
//   - sans statut (l'encart d'un ticket) : les dernières demandes d'abord.
// Liste FERMÉE : la colonne et le sens sont choisis ici, jamais par le client.
type ApprovalSort = { column: "requested_at" | "decided_at"; descending: boolean };

export function approvalSort(status: ApprovalStatus | undefined): ApprovalSort {
  if (status === "pending") return { column: "requested_at", descending: false };
  if (status) return { column: "decided_at", descending: true };
  return { column: "requested_at", descending: true };
}

// Le contrat. Chaque méthode prend le tenant : impossible de lire ou trancher la demande d'un autre client.
export interface ApprovalRequestRepository {
  // created: false → une demande ACTIVE (en attente ou approuvée) existe déjà pour cette facture et ce motif :
  // on la renvoie au lieu d'en créer une 2e (idempotence, et pas de double remboursement).
  create(input: NewApprovalRequest): Promise<{ request: ApprovalRequest; created: boolean }>;
  findById(tenantId: string, id: string): Promise<ApprovalRequest | null>;
  // 5.2d-2 : remplace list() — une liste peut être longue, on la lit par pages.
  listPage(tenantId: string, query: ApprovalPageQuery): Promise<ApprovalPage>;
  // 9.2d : les dernières demandes d'UN client, tous statuts et tous tickets confondus (l'outil getRefundRequests).
  listForCustomer(tenantId: string, customerId: string, limit: number): Promise<ApprovalRequest[]>;
  // Combien de demandes EN ATTENTE cet utilisateur peut trancher (le badge de l'onglet), sur tout le tenant.
  countDecidable(tenantId: string, scope: ApprovalScope): Promise<number>;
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

  async listPage(tenantId: string, query: ApprovalPageQuery): Promise<ApprovalPage> {
    // Un curseur dont l'id n'est pas un uuid a été fabriqué à la main : page vide (comme findById → null),
    // plutôt qu'une erreur de syntaxe uuid de PostgreSQL (500).
    if (query.cursor && !UUID.test(query.cursor.key.id)) return { items: [], nextKey: null, prevKey: null, total: 0, offset: 0 };

    const { column, descending } = approvalSort(query.status);
    const backward = query.cursor?.direction === "before";
    // Le sens de LECTURE : celui de l'affichage pour « Suivant », l'inverse pour « Précédent ».
    const readDescending = backward ? !descending : descending;
    const order = readDescending ? "DESC" : "ASC";
    const where = `tenant_id = $1 AND ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR ticket_id = $3)`;

    // column et order viennent de approvalSort (liste fermée) : rien du client n'est collé dans le SQL.
    const { rows } = await this.db.query<ApprovalRow & { sort_key: string }>(
      `SELECT *, ${column}::text AS sort_key
         FROM approval_requests
        WHERE ${where}
          AND ($4::timestamptz IS NULL OR (${column}, id) ${readDescending ? "<" : ">"} ($4::timestamptz, $5::uuid))
        ORDER BY ${column} ${order}, id ${order}
        LIMIT $6`,
      [tenantId, query.status ?? null, query.ticketId ?? null, query.cursor?.key.sortKey ?? null, query.cursor?.key.id ?? null, query.limit + 1],
    );
    const hasMore = rows.length > query.limit;
    // En reculant, on est arrivé au DÉBUT de la liste : on renvoie la vraie page 1, pleine.
    // Sans ça, si une ligne de la page 1 a disparu (traitée, supprimée), « Précédent » afficherait « 1–9 ».
    if (backward && !hasMore) return this.listPage(tenantId, { ...query, cursor: null });
    const pageRows = rows.slice(0, query.limit);
    if (backward) pageRows.reverse();

    const keyOf = (r: { sort_key: string; id: string } | undefined): PageKey | null => (r ? { sortKey: r.sort_key, id: r.id } : null);
    const first = pageRows[0];
    const last = pageRows.at(-1);

    // « Avant la page » = avant le premier élément, dans l'ordre d'AFFICHAGE.
    const { rows: countRows } = await this.db.query<{ total: number; offset: number }>(
      `SELECT count(*)::int AS "total",
              count(*) FILTER (WHERE (${column}, id) ${descending ? ">" : "<"} ($4::timestamptz, $5::uuid))::int AS "offset"
         FROM approval_requests
        WHERE ${where}`,
      [tenantId, query.status ?? null, query.ticketId ?? null, first?.sort_key ?? null, first?.id ?? null],
    );

    return {
      items: pageRows.map(toRequest),
      nextKey: backward ? keyOf(last) : hasMore ? keyOf(last) : null,
      prevKey: backward ? (hasMore ? keyOf(first) : null) : query.cursor ? keyOf(first) : null,
      total: countRows[0]?.total ?? 0,
      offset: countRows[0]?.offset ?? 0,
    };
  }

  async listForCustomer(tenantId: string, customerId: string, limit: number): Promise<ApprovalRequest[]> {
    const { rows } = await this.db.query<ApprovalRow>(
      "SELECT * FROM approval_requests WHERE tenant_id = $1 AND customer_id = $2 ORDER BY requested_at DESC, id DESC LIMIT $3",
      [tenantId, customerId, limit],
    );
    return rows.map(toRequest);
  }

  async countDecidable(tenantId: string, scope: ApprovalScope): Promise<number> {
    // La traduction SQL de canApprove, à partir des DONNÉES calculées par la policy (approvalScope).
    const { rows } = await this.db.query<{ count: number }>(
      `SELECT count(*)::int AS "count"
         FROM approval_requests
        WHERE tenant_id = $1
          AND status = 'pending'
          AND required_level = ANY($2::text[])
          AND (required_level = ANY($3::text[]) OR requested_by <> $4)`,
      [tenantId, scope.levels, scope.selfApprovalLevels, scope.userId],
    );
    return rows[0]?.count ?? 0;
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

// Un repository en mémoire, fidèle au contrat du vrai (idempotence, tenant, décision unique).
// Pour les tests ET l'éval de l'agent : chaque scénario a sa propre « base », vide, isolée des autres.
export class InMemoryApprovalRequestRepository implements ApprovalRequestRepository {
  readonly saved: ApprovalRequest[] = [];
  private decisions = 0;

  async create(input: NewApprovalRequest) {
    const existing = this.saved.find(
      (r) => r.tenantId === input.tenantId && r.invoiceId === input.invoiceId && r.reason === input.reason && r.status !== "rejected",
    );
    if (existing) return { request: existing, created: false };
    const request: ApprovalRequest = {
      ...input,
      id: `req-${this.saved.length + 1}`,
      status: "pending",
      // Une minute d'écart entre deux demandes : l'ordre de la file est celui de la création, comme en base.
      requestedAt: new Date(Date.parse("2026-11-28T10:00:00.000Z") + this.saved.length * 60_000).toISOString(),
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

  // Même contrat que la version SQL (ordre, curseur dans les deux sens, total, offset), en mémoire.
  async listPage(tenantId: string, query: ApprovalPageQuery): Promise<ApprovalPage> {
    const { column, descending } = approvalSort(query.status);
    const sortKey = (r: ApprovalRequest) => (column === "decided_at" ? (r.decidedAt ?? "") : r.requestedAt);
    // Compare deux positions (clé de tri, puis id) dans l'ordre d'AFFICHAGE : < 0 = a vient avant b.
    const compare = (a: PageKey, b: PageKey) => {
      const byKey = Date.parse(a.sortKey) - Date.parse(b.sortKey) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      return descending ? -byKey : byKey;
    };
    const keyOf = (r: ApprovalRequest): PageKey => ({ sortKey: sortKey(r), id: r.id });

    const matching = this.saved
      .filter((r) => r.tenantId === tenantId && (!query.status || r.status === query.status) && (!query.ticketId || r.ticketId === query.ticketId))
      .sort((a, b) => compare(keyOf(a), keyOf(b)));

    const cursor = query.cursor;
    const backward = cursor?.direction === "before";
    let pageItems: ApprovalRequest[];
    let hasMore: boolean;
    if (!cursor) {
      pageItems = matching.slice(0, query.limit);
      hasMore = matching.length > query.limit;
    } else if (backward) {
      const before = matching.filter((r) => compare(keyOf(r), cursor.key) < 0);
      pageItems = before.slice(-query.limit);
      hasMore = before.length > query.limit;
      if (!hasMore) return this.listPage(tenantId, { ...query, cursor: null }); // arrivé au début : la vraie page 1
    } else {
      const after = matching.filter((r) => compare(keyOf(r), cursor.key) > 0);
      pageItems = after.slice(0, query.limit);
      hasMore = after.length > query.limit;
    }

    const first = pageItems[0];
    const last = pageItems.at(-1);
    return {
      items: pageItems,
      nextKey: last && (backward || hasMore) ? keyOf(last) : null,
      prevKey: first && (backward ? hasMore : cursor) ? keyOf(first) : null,
      total: matching.length,
      offset: first ? matching.indexOf(first) : 0,
    };
  }

  async listForCustomer(tenantId: string, customerId: string, limit: number) {
    return this.saved.filter((r) => r.tenantId === tenantId && r.customerId === customerId).reverse().slice(0, limit);
  }

  async countDecidable(tenantId: string, scope: ApprovalScope) {
    return this.saved.filter(
      (r) =>
        r.tenantId === tenantId &&
        r.status === "pending" &&
        scope.levels.includes(r.requiredLevel) &&
        (scope.selfApprovalLevels.includes(r.requiredLevel) || r.requestedBy !== scope.userId),
    ).length;
  }

  async decide(tenantId: string, id: string, decision: ApprovalDecision) {
    const request = this.saved.find((r) => r.tenantId === tenantId && r.id === id && r.status === "pending");
    if (!request) return null;
    Object.assign(request, {
      status: decision.status,
      decidedBy: decision.decidedBy,
      decidedAt: new Date(Date.parse("2026-11-28T11:00:00.000Z") + this.decisions++ * 60_000).toISOString(),
      decisionNote: decision.note ?? null,
    });
    return request;
  }
}