import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import type { MemberService } from "../services/member-service.js";

const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  after: z.string().max(500).optional(),
});

// Les rôles qui existent CHEZ un client. Pas « operator » : un opérateur ne peut pas en créer un autre depuis l'écran.
const inviteBody = z.strictObject({
  email: z.email("adresse e-mail invalide").max(254),
  role: z.enum(["agent", "team_lead", "head_of_support", "admin"]),
});

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error));
  return parsed.data;
}

type TenantParams = { tenantId: string };
type MemberParams = TenantParams & { memberId: string };

// 8.5g : le client est dans l'ADRESSE, pas dans le jeton. C'est une exception, réservée à l'équipe DeskMind :
// le service vérifie ce droit avant toute lecture.
export function createMemberController({ memberService }: { memberService: MemberService }) {
  return {
    list: async (req: Request<TenantParams>, res: Response) => {
      res.json(await memberService.list(authOf(res), req.params.tenantId, parse(pageQuery, req.query)));
    },
    invite: async (req: Request<TenantParams>, res: Response) => {
      res.status(201).json(await memberService.invite(authOf(res), req.params.tenantId, parse(inviteBody, req.body)));
    },
    remove: async (req: Request<MemberParams>, res: Response) => {
      await memberService.remove(authOf(res), req.params.tenantId, req.params.memberId);
      res.status(204).end();
    },
  };
}