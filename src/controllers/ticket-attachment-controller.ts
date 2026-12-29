import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import type { TicketAttachmentService } from "../services/ticket-attachment-service.js";

type TicketParams = { id: string };
type AttachmentParams = TicketParams & { attachmentId: string };

function attachmentIdOf(params: AttachmentParams): string {
  const id = z.uuid().safeParse(params.attachmentId);
  if (!id.success) throw new ValidationError("identifiant d'image invalide");
  return id.data;
}

export function createTicketAttachmentController({ ticketAttachmentService: service }: { ticketAttachmentService: TicketAttachmentService }) {
  return {
    list: async (req: Request<TicketParams>, res: Response) => {
      res.json(await service.list(authOf(res), req.params.id));
    },
    content: async (req: Request<AttachmentParams>, res: Response) => {
      res.type("image/webp").send(await service.content(authOf(res), req.params.id, attachmentIdOf(req.params)));
    },
    add: async (req: Request<TicketParams>, res: Response) => {
      if (!req.file) throw new ValidationError("Fichier manquant (champ « file » d'un formulaire multipart)");
      res.status(201).json(await service.add(authOf(res), req.params.id, req.file.buffer));
    },
    // 9.2b
    readFacts: async (req: Request<AttachmentParams>, res: Response) => {
      res.json(await service.readFacts(authOf(res), req.params.id, attachmentIdOf(req.params)));
    },
  };
}