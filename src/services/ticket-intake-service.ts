import type { AuthContext } from "../auth/auth-context.js";
import type { CustomerDirectory } from "../clients/crm-client.js";
import { ForbiddenError } from "../errors.js";
import type { Logger } from "../observability/logger.js";
import { redactSensitive } from "../policies/sensitive-data.js";
import type { TicketRepository } from "../repositories/ticket-repository.js";
import type { Ticket } from "../types/ticket.js";

export interface IncomingTicket {
  requesterEmail: string;
  subject: string;
  body: string;
}

// 9.1b : la SEULE porte d'entrée des tickets. Le formulaire passe ici ; un e-mail reçu ou Zendesk passeront ici aussi.
export class TicketIntakeService {
  constructor(
    private readonly tickets: TicketRepository,
    private readonly customers: CustomerDirectory,
    private readonly logger: Logger,
  ) {}

  async create(auth: AuthContext, incoming: IncomingTicket): Promise<Ticket> {
    if (auth.role === "operator") throw new ForbiddenError("Seul le support d'un client peut créer un ticket"); // 8.3b
    const requesterEmail = incoming.requesterEmail.toLowerCase();
    // C'est le SERVEUR qui reconnaît le client. Ce que dit le message (« je suis le client X ») ne compte pas :
    // l'agent IA lira les factures de ce client-là, et de lui seul.
    const customerId = await this.customers.findCustomerIdByEmail(auth.tenantId, requesterEmail);
    // Masqué AVANT d'être enregistré : un numéro de carte n'a rien à faire dans notre base.
    const subject = redactSensitive(incoming.subject);
    const body = redactSensitive(incoming.body);

    const ticket = await this.tickets.create({
      tenantId: auth.tenantId,
      ...(customerId && { customerId }),
      requesterEmail,
      subject: subject.text,
      body: body.text,
    });
    this.logger.info(
      {
        event: "ticket.created", ticketId: ticket.id, tenantId: auth.tenantId, createdBy: auth.userId,
        customerFound: customerId !== null, redacted: [...new Set([...subject.kinds, ...body.kinds])],
      },
      "ticket créé",
    );
    return ticket;
  }
}