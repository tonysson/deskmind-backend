import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider } from "../llm/llm-provider.js";
import { TICKET_SUMMARY_SYSTEM, buildTicketSummaryMessage } from "../prompts/ticket-summary.js";
import type { TicketService } from "./ticket-service.js";

export interface TicketSummary {
  ticketId: string;
  summary: string;
  model: string;
}

export class TicketSummaryService {
  private readonly tickets: TicketService;
  private readonly llm: LlmProvider;

  constructor(tickets: TicketService, llm: LlmProvider) {
    this.tickets = tickets;
    this.llm = llm;
  }

  async summarize(tenantId: string, ticketId: string): Promise<TicketSummary> {
    // 1. On réutilise TicketService : isolation par tenant et 404 gratuits.
    const ticket = await this.tickets.get(tenantId, ticketId);

    // 2. On appelle le LLM à travers NOTRE interface.
    const response = await this.llm.complete({
      operation: "ticket.summary",
      system: TICKET_SUMMARY_SYSTEM,
      messages: [{ role: "user", content: buildTicketSummaryMessage(ticket) }],
      maxTokens: 1000,
    });

    // 3. On ne fait pas confiance aveuglément à la réponse.
    const summary = response.text.trim();
    if (response.stopReason !== "end_turn" || summary === "") {
      throw new LlmError("invalid_output", `Résumé inutilisable (stopReason=${response.stopReason})`);
    }

    return { ticketId: ticket.id, summary, model: response.model };
  }
}