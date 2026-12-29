import type { AuthContext } from "../auth/auth-context.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { normalizeImage } from "../images/normalize-image.js";
import type { TicketAttachment, TicketAttachmentRepository } from "../repositories/ticket-attachment-repository.js";
import type { ImageFacts } from "../types/image-facts.js";
import type { ImageReader } from "./image-reader.js";
import type { TicketService } from "./ticket-service.js";

export const MAX_ATTACHMENTS_PER_TICKET = 5; // l'IA les lit toutes (9.2b) : chaque image a un prix

// 9.2a : les images d'un ticket. Le ticket d'un autre client répond 404, et ses images aussi.
export class TicketAttachmentService {
  constructor(
    private readonly tickets: Pick<TicketService, "get">,
    private readonly attachments: TicketAttachmentRepository,
    private readonly reader: Pick<ImageReader, "read">, // 9.2b
  ) {}

  async list(auth: AuthContext, ticketId: string): Promise<TicketAttachment[]> {
    await this.tickets.get(auth.tenantId, ticketId);
    return this.attachments.list(auth.tenantId, ticketId);
  }

  async content(auth: AuthContext, ticketId: string, id: string): Promise<Buffer> {
    const content = await this.attachments.content(auth.tenantId, ticketId, id);
    if (!content) throw new NotFoundError("Image introuvable");
    return content;
  }

  async add(auth: AuthContext, ticketId: string, bytes: Buffer): Promise<TicketAttachment> {
    const ticket = await this.tickets.get(auth.tenantId, ticketId);
    if (ticket.status === "closed") throw new ConflictError("Ce ticket est clos : on ne peut plus rien y joindre");
    const existing = await this.attachments.list(auth.tenantId, ticketId);
    if (existing.length >= MAX_ATTACHMENTS_PER_TICKET) throw new ConflictError(`${MAX_ATTACHMENTS_PER_TICKET} images au maximum par ticket`);

    const image = await normalizeImage(bytes);
    return this.attachments.add({ ...image, tenantId: auth.tenantId, ticketId, uploadedBy: auth.userId });
  }

  // 9.2b : à part de l'envoi. Si l'IA est en panne, l'image est déjà enregistrée, et on peut redemander la lecture.
  async readFacts(auth: AuthContext, ticketId: string, id: string): Promise<ImageFacts> {
    const image = (await this.list(auth, ticketId)).find((attachment) => attachment.id === id);
    if (!image) throw new NotFoundError("Image introuvable");
    if (image.facts) return image.facts; // déjà lue : on ne paie pas deux fois

    const facts = await this.reader.read(await this.content(auth, ticketId, id));
    await this.attachments.saveFacts(auth.tenantId, ticketId, id, facts);
    return facts;
  }

  // 9.2c : tout ce qui a été lu sur ce ticket, dans l'ordre. Une image pas encore lue l'est maintenant.
  // null = lecture en échec : une image illisible ne doit pas empêcher l'agent de répondre. (L'erreur est déjà dans la ligne llm.call.)
  async allFacts(auth: AuthContext, ticketId: string): Promise<(ImageFacts | null)[]> {
    const images = await this.list(auth, ticketId);
    return Promise.all(images.map((image) => this.readFacts(auth, ticketId, image.id).catch(() => null)));
  }
}