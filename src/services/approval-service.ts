import type { AuthContext } from "../auth/auth-context.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import type { Logger } from "../observability/logger.js";
import { approvalScope, canApprove, type ApprovalDenial } from "../policies/approval.js";
import type { ApprovalRequestRepository } from "../repositories/approval-request-repository.js";
import type { UserDirectory } from "../repositories/user-repository.js";
import type { ApprovalListFilter, ApprovalRequest } from "../types/approval.js";
import { decodeCursor, encodeCursor, type Page, type PageDirection } from "../types/page.js";

// Une demande + « l'utilisateur connecté peut-il la trancher ? ». Le front affiche les boutons selon ce champ,
// mais c'est decide() qui fait foi : un bouton caché n'est pas une sécurité.
// Les e-mails servent à l'affichage : null = la personne n'a plus accès (ou personne n'a encore décidé).
export type ApprovalView = ApprovalRequest & {
  canDecide: boolean;
  requestedByEmail: string | null;
  decidedByEmail: string | null;
};

// 5.2d-2 : une page de demandes + le compteur de l'onglet (« 3 à trancher », sur TOUT le tenant, pas sur la page).
export interface ListApprovalsQuery extends ApprovalListFilter {
  limit: number;
  cursor?: { value: string; direction: PageDirection };
}

export type ApprovalListPage = Page<ApprovalView> & { total: number; offset: number; counts: { toDecide: number } };

const DENIAL_MESSAGES: Record<ApprovalDenial, string> = {
  not_in_chain: "Votre rôle ne permet pas de valider des remboursements",
  role_too_low: "Cette demande doit être validée par un niveau supérieur",
  self_approval: "Vous ne pouvez pas valider votre propre demande",
};

export class ApprovalService {
  constructor(
    private readonly approvals: ApprovalRequestRepository,
    private readonly logger: Logger,
    private readonly users: UserDirectory,
  ) {}

  async list(auth: AuthContext, query: ListApprovalsQuery): Promise<ApprovalListPage> {
    const key = query.cursor ? decodeCursor(query.cursor.value) : null;
    if (query.cursor && !key) throw new ValidationError("curseur de pagination invalide");
    const cursor = query.cursor && key ? { key, direction: query.cursor.direction } : null;
    const filter = { ...(query.status && { status: query.status }), ...(query.ticketId && { ticketId: query.ticketId }) };

    // Le tenant vient du JETON. Les deux lectures sont indépendantes : en parallèle.
    const [page, toDecide] = await Promise.all([
      this.approvals.listPage(auth.tenantId, { limit: query.limit, cursor, ...filter }),
      this.approvals.countDecidable(auth.tenantId, approvalScope(auth)),
    ]);
    return {
      items: await this.views(auth, page.items),
      nextCursor: page.nextKey ? encodeCursor(page.nextKey) : null,
      prevCursor: page.prevKey ? encodeCursor(page.prevKey) : null,
      total: page.total,
      offset: page.offset,
      counts: { toDecide },
    };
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

  private async view(auth: AuthContext, request: ApprovalRequest): Promise<ApprovalView> {
    const [view] = await this.views(auth, [request]);
    return view!;
  }

  // Toute la page d'un coup : UNE requête pour les e-mails, pas une par demande.
  private async views(auth: AuthContext, requests: ApprovalRequest[]): Promise<ApprovalView[]> {
    const ids = new Set(requests.flatMap((r) => (r.decidedBy ? [r.requestedBy, r.decidedBy] : [r.requestedBy])));
    const emails = await this.users.emailsOf(auth.tenantId, [...ids]);
    return requests.map((r) => ({
      ...r,
      canDecide: r.status === "pending" && canApprove(auth, { level: r.requiredLevel, requestedBy: r.requestedBy }).allowed,
      requestedByEmail: emails.get(r.requestedBy) ?? null,
      decidedByEmail: r.decidedBy ? (emails.get(r.decidedBy) ?? null) : null,
    }));
  }
}