import { LlmError } from "../llm/llm-error.js";
import type { LlmStreamProvider } from "../llm/llm-provider.js";
import { TICKET_SUMMARY_SYSTEM, buildTicketSummaryMessage } from "../prompts/ticket-summary.js";
import type { Ticket } from "../types/ticket.js";
import type { TicketService } from "./ticket-service.js";

// Les événements que NOTRE API envoie au front. Le front ne voit jamais ceux de Claude.
export type SummaryStreamEvent =
  | { type: "status"; status: "thinking" | "writing" }
  | { type: "text_delta"; text: string }
  | { type: "done"; ticketId: string; model: string };

export class TicketSummaryStreamService {
  private readonly tickets: TicketService;
  private readonly streamer: LlmStreamProvider;

  constructor(tickets: TicketService, streamer: LlmStreamProvider) {
    this.tickets = tickets;
    this.streamer = streamer;
  }

  // Étape 1, AVANT le flux : on vérifie les droits. Un 404 reste un vrai 404 HTTP.
  async open(tenantId: string, ticketId: string, signal?: AbortSignal): Promise<AsyncIterable<SummaryStreamEvent>> {
    const ticket = await this.tickets.get(tenantId, ticketId);
    return this.events(ticket, signal);
  }

  // Étape 2, le flux lui-même.
  private async *events(ticket: Ticket, signal?: AbortSignal): AsyncIterable<SummaryStreamEvent> {
    yield { type: "status", status: "thinking" };

    let text = "";
    const llmEvents = this.streamer.stream(
      {
        operation: "ticket.summary.stream",
        system: TICKET_SUMMARY_SYSTEM,
        messages: [{ role: "user", content: buildTicketSummaryMessage(ticket) }],
        maxTokens: 1000,
      },
      signal,
    );

    for await (const event of llmEvents) {
      if (event.type === "text_delta") {
        if (text === "") yield { type: "status", status: "writing" }; // le premier mot arrive
        text += event.text;
        yield { type: "text_delta", text: event.text };
      } else {
        // Même règle qu'en non-streaming : une réponse coupée ou vide est refusée… même si elle est déjà affichée.
        if (event.response.stopReason !== "end_turn" || text.trim() === "") {
          throw new LlmError("invalid_output", `Résumé inutilisable (stopReason=${event.response.stopReason})`);
        }
        yield { type: "done", ticketId: ticket.id, model: event.response.model };
      }
    }
  }
}