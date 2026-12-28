import type { AuthContext, Role } from "../auth/auth-context.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import type { Logger } from "../observability/logger.js";
import { canManageMembers } from "../policies/operator.js";
import type { Member, MemberRepository } from "../repositories/member-repository.js";
import { decodeCursor, encodeCursor } from "../types/page.js";

export interface MemberListPage {
  tenantName: string;
  items: Member[];
  nextCursor: string | null;
  total: number;
}

// 8.5g : l'équipe DeskMind ouvre et ferme l'accès des personnes d'un client.
export class MemberService {
  constructor(
    private readonly members: MemberRepository,
    private readonly logger: Logger,
  ) {}

  async list(auth: AuthContext, tenantId: string, query: { limit: number; after?: string }): Promise<MemberListPage> {
    const tenantName = await this.openTenant(auth, tenantId);
    const after = query.after ? decodeCursor(query.after) : null;
    if (query.after && !after) throw new ValidationError("curseur de pagination invalide");

    const page = await this.members.listPage(tenantId, { limit: query.limit, after });
    return { tenantName, items: page.items, nextCursor: page.nextKey ? encodeCursor(page.nextKey) : null, total: page.total };
  }

  async invite(auth: AuthContext, tenantId: string, person: { email: string; role: Role }): Promise<Member> {
    await this.openTenant(auth, tenantId);
    const member = await this.members.add({ ...person, tenantId });
    if (!member) throw new ConflictError("Cette adresse a déjà un accès à DeskMind");
    // Journal d'audit : qui a ouvert quel accès. L'identifiant, pas l'e-mail (donnée personnelle, 8.2b).
    this.logger.info(
      { event: "member.invited", operatorId: auth.userId, memberId: member.id, memberTenantId: tenantId, memberRole: member.role },
      "accès ouvert",
    );
    return member;
  }

  async remove(auth: AuthContext, tenantId: string, memberId: string): Promise<void> {
    await this.openTenant(auth, tenantId);
    if (!(await this.members.remove(tenantId, memberId))) throw new NotFoundError("Cette personne n'a plus d'accès");
    this.logger.info({ event: "member.removed", operatorId: auth.userId, memberId, memberTenantId: tenantId }, "accès retiré");
  }

  // Le droit d'abord, l'existence ensuite : quelqu'un d'extérieur n'apprend pas quels clients existent.
  private async openTenant(auth: AuthContext, tenantId: string): Promise<string> {
    if (!canManageMembers(auth)) throw new ForbiddenError("Réservé à l'équipe DeskMind");
    const name = await this.members.tenantName(tenantId);
    if (!name) throw new NotFoundError("Client introuvable");
    return name;
  }
}