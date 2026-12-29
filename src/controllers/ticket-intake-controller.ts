import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import { PROMPT_INPUT_LIMITS } from "../policies/prompt-limits.js";
import type { TicketIntakeService } from "../services/ticket-intake-service.js";

// Les mêmes tailles que celles du prompt : un ticket accepté ici sera lu EN ENTIER par l'IA.
// strictObject : un champ en trop (customerId, status…) est refusé, pas ignoré en silence.
const ticketBody = z.strictObject({
  requesterEmail: z.email("adresse e-mail invalide").max(254),
  subject: z.string().trim().min(1).max(PROMPT_INPUT_LIMITS.ticketSubject),
  body: z.string().trim().min(1).max(PROMPT_INPUT_LIMITS.ticketBody),
});

export function createTicketIntakeController({ ticketIntakeService }: { ticketIntakeService: TicketIntakeService }) {
  return {
    create: async (req: Request, res: Response) => {
      const parsed = ticketBody.safeParse(req.body);
      if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error));
      res.status(201).json(await ticketIntakeService.create(authOf(res), parsed.data));
    },
  };
}