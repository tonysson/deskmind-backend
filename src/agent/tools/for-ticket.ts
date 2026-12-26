import { z } from "zod";
import { NotFoundError } from "../../errors.js";
import type { TicketService } from "../../services/ticket-service.js";
import { type Tool, ToolError } from "./tool.js";

// looseObject : garde aussi les autres champs, ceux de l'outil enveloppé.
const ticketArg = z.looseObject({
  ticketId: z.string().trim().min(1).max(50).describe("L'identifiant du ticket concerné, ex. « f1 »"),
});

// 6.1c : ENVELOPPE un outil qui a besoin d'un client, pour un appelant qui n'a pas de ticket ouvert (MCP).
// L'appelant donne un ticketId. C'est NOTRE code qui en déduit le client, dans le tenant du jeton.
// L'outil enveloppé ne change pas : il reçoit le même contexte que lorsque notre agent travaille sur le ticket.
export function forTicket(tool: Tool, tickets: Pick<TicketService, "get">): Tool {
  const toolArgs = tool.args;
  if (!(toolArgs instanceof z.ZodObject)) throw new Error(`${tool.name} : ses arguments doivent être un z.object`);
  return {
    name: tool.name,
    description: `${tool.description} Le ticket en cours est celui de ticketId : ne le devine jamais, demande-le s'il n'est pas donné.`,
    args: toolArgs.extend(ticketArg.shape),
    async execute(input, ctx, signal) {
      // 6.1d : on RETIRE ticketId avant d'appeler l'outil. proposeRefund refuse tout champ qu'il ne connaît pas.
      // Le reste (toolInput) est déjà validé : le registre a vérifié le formulaire complet.
      const { ticketId, ...toolInput } = ticketArg.parse(input);
      // get filtre par tenant : le ticket d'un autre espace client donne la même erreur qu'un ticket inexistant.
      const ticket = await tickets.get(ctx.tenantId, ticketId).catch((error: unknown) => {
        throw error instanceof NotFoundError ? new ToolError("ticket_not_found") : error;
      });
      return tool.execute(toolInput, { ...ctx, ticketId: ticket.id, ...(ticket.customerId ? { customerId: ticket.customerId } : {}) }, signal);
    },
  };
}