import { pino } from "pino";
import type { ApprovalRequestRepository } from "../../src/repositories/approval-request-repository.js";
import { ApprovalService } from "../../src/services/approval-service.js";
import type { ApprovalDecision, ApprovalRequest, ApprovalStatus, NewApprovalRequest } from "../../src/types/approval.js";

// Un repository en mémoire, fidèle au contrat du vrai (idempotence, tenant, décision unique).
// Le comportement SQL lui-même est vérifié par le test .db ; ici on teste ce qu'il y a AUTOUR.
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

// Pour les tests qui construisent l'application sans s'intéresser aux approbations.
export function unusedApprovalService(): ApprovalService {
  return new ApprovalService(new InMemoryApprovalRequestRepository(), pino({ level: "silent" }));
}