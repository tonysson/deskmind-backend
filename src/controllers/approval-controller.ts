import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import type { ApprovalService } from "../services/approval-service.js";

export interface ApprovalControllerDeps {
  approvalService: ApprovalService;
}

// 5.2d-2 : ?status=pending&limit=10&after=… (ou before=…). Tout est borné, comme pour les documents.
const listQuery = z
  .object({
    status: z.enum(["pending", "approved", "rejected"]).optional(),
    ticketId: z.string().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    after: z.string().max(500).optional(),
    before: z.string().max(500).optional(),
  })
  .refine((v) => !(v.after && v.before), { message: "after et before sont exclusifs" });
const approveBody = z.object({ note: z.string().trim().max(500).optional() });
// Un refus se JUSTIFIE : l'agent doit pouvoir l'expliquer au client, et l'audit doit savoir pourquoi.
const rejectBody = z.object({
  note: z.string({ error: "motif du refus obligatoire" }).trim().min(3, "motif du refus obligatoire").max(500),
});

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error));
  return parsed.data;
}

export function createApprovalController(deps: ApprovalControllerDeps) {
  return {
    list: async (req: Request, res: Response) => {
      const { status, ticketId, limit, after, before } = parse(listQuery, req.query);
      const cursor = after ? { value: after, direction: "after" as const } : before ? { value: before, direction: "before" as const } : undefined;
      res.json(await deps.approvalService.list(authOf(res), { limit, ...(status && { status }), ...(ticketId && { ticketId }), ...(cursor && { cursor }) }));
    },
    get: async (req: Request<{ id: string }>, res: Response) => {
      res.json(await deps.approvalService.get(authOf(res), req.params.id));
    },
    approve: async (req: Request<{ id: string }>, res: Response) => {
      const { note } = parse(approveBody, req.body);
      res.json(await deps.approvalService.decide(authOf(res), req.params.id, "approved", note));
    },
    reject: async (req: Request<{ id: string }>, res: Response) => {
      const { note } = parse(rejectBody, req.body);
      res.json(await deps.approvalService.decide(authOf(res), req.params.id, "rejected", note));
    },
  };
}