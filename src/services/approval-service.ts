import type { AuthContext } from "../auth/auth-context.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors.js";
import type { Logger } from "../observability/logger.js";
import { canApprove, type ApprovalDenial } from "../policies/approval.js";
import type { ApprovalRequestRepository } from "../repositories/approval-request-repository.js";
import type { ApprovalRequest, ApprovalStatus } from "../types/approval.js";

// Une demande + « l'utilisateur connecté peut-il la trancher ? ». Le front affiche les boutons selon ce champ,
// mais c'est decide() qui fait foi : un bouton caché n'est pas une sécurité.
export type ApprovalView = ApprovalRequest & { canDecide: boolean };

const DENIAL_MESSAGES: Record<ApprovalDenial, string> = {
  not_in_chain: "Votre rôle ne permet pas de valider des remboursements",
  role_too_low: "Cette demande doit être validée par un niveau supérieur",
  self_approval: "Vous ne pouvez pas valider votre propre demande",
};

export class ApprovalService {
  constructor(
    private readonly approvals: ApprovalRequestRepository,
    private readonly logger: Logger,
  ) {}

  async list(auth: AuthContext, filter: { status?: ApprovalStatus; ticketId?: string } = {}): Promise<ApprovalView[]> {
    const requests = await this.approvals.list(auth.tenantId, filter); // le tenant vient du JETON
    return requests.map((r) => this.view(auth, r));
  }

  async get(auth: AuthContext, id: string): Promise<ApprovalView> {
    const request = await this.approvals.findById(auth.tenantId, id);
    if (!request) throw new NotFoundError("Demande introuvable");
    return this.view(auth, request);
  }

  async decide(auth: AuthContext, id: string, status: "approved" | "rejected", note?: string): Promise<ApprovalView> {
    const request = await this.approvals.findById(auth.tenantId, id);
    if (!request) throw new NotFoundError("Demande introuvable"); // y compris celle d'un AUTRE tenant : 404, pas 403
    if (request.status !== "pending") throw new ConflictError("Demande déjà traitée");

    // La règle d'argent, vérifiée CÔTÉ SERVEUR, avec le rôle du JETON.
    const check = canApprove(auth, { level: request.requiredLevel, requestedBy: request.requestedBy });
    if (!check.allowed) throw new ForbiddenError(DENIAL_MESSAGES[check.reason]);

    const decided = await this.approvals.decide(auth.tenantId, id, { status, decidedBy: auth.userId, ...(note ? { note } : {}) });
    if (!decided) throw new ConflictError("Demande déjà traitée"); // un autre valideur a cliqué juste avant

    // Journal d'audit : qui a décidé quoi, sur quel montant. Une ligne par décision, sans la note (texte libre).
    this.logger.info(
      {
        event: "approval.decided",
        tenantId: auth.tenantId,
        approvalId: id,
        ticketId: decided.ticketId,
        status,
        amountTtcCents: decided.amountTtcCents,
        requiredLevel: decided.requiredLevel,
        requestedBy: decided.requestedBy,
        decidedBy: auth.userId,
        decidedByRole: auth.role,
      },
      "Demande d'approbation tranchée",
    );
    return this.view(auth, decided);
  }

  private view(auth: AuthContext, request: ApprovalRequest): ApprovalView {
    const canDecide =
      request.status === "pending" && canApprove(auth, { level: request.requiredLevel, requestedBy: request.requestedBy }).allowed;
    return { ...request, canDecide };
  }
}