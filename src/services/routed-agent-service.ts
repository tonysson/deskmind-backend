import type { ToolContext } from "../agent/tools/tool.js";
import { LlmError } from "../llm/llm-error.js";
import type { Logger } from "../observability/logger.js";
import { chooseTicketRoute, type TicketRoute } from "../policies/ticket-route.js";
import type { Ticket } from "../types/ticket.js";
import type { AgentEvent, AgentRunInput, AgentService } from "./agent-service.js";
import type { DoubleChargeWorkflow } from "./double-charge-workflow.js";
import type { TicketService } from "./ticket-service.js";
import type { TicketTriager } from "./ticket-triager.js";

export interface RoutedAgentServiceDeps {
  agent: Pick<AgentService, "stream">;
  tickets: Pick<TicketService, "get">;
  triager: Pick<TicketTriager, "triage">;
  doubleCharge: Pick<DoubleChargeWorkflow, "run">;
  logger: Logger;
}

// 6.2c : l'AIGUILLAGE. Il enveloppe l'agent, comme CachedAskService enveloppe AskService : même méthode stream,
// mêmes événements. La route et l'écran ne voient pas la différence.
// Une seule règle : au moindre doute, l'agent, c'est-à-dire le comportement d'avant.
export class RoutedAgentService {
  constructor(private readonly deps: RoutedAgentServiceDeps) {}

  async *stream(input: AgentRunInput, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    const { ctx } = input;
    // 9.2c : le tri et le workflow ne lisent que le TEXTE du ticket. S'il y a des captures, ils pourraient rater l'essentiel : l'agent.
    if (ctx.ticketId && !input.hasCaptures) {
      yield { type: "status", status: "thinking", turn: 1 }; // le tri prend ~0,6 s : l'écran réagit tout de suite
      const ticket = await this.deps.tickets.get(ctx.tenantId, ctx.ticketId);
      const route = await this.chooseRoute(ticket, ctx);
      // L'utilisateur a cliqué sur Stop pendant le tri : on s'arrête AVANT de créer une demande.
      if (signal?.aborted) throw new LlmError("aborted", "Assistance annulée");

      if (route === "double_charge_workflow") {
        const result = await this.deps.doubleCharge.run(ticket, ctx);
        if (result.status === "done") {
          const { answer, toolCall, usage, outputFlags } = result;
          const { turn, name } = toolCall;
          yield { type: "tool_call", id: "workflow", turn, name, input: toolCall.input };
          yield { type: "tool_result", id: "workflow", turn, name, output: toolCall.output, isError: toolCall.isError, durationMs: toolCall.durationMs };
          yield { type: "done", stopReason: "answered", answer, toolCalls: [toolCall], turns: 1, usage, outputFlags };
          return;
        }
        // « Pas pour moi » : rien n'a été créé, l'agent reprend le ticket depuis le début.
      }
    }
    yield* this.deps.agent.stream(input, signal);
  }

  private async chooseRoute(ticket: Ticket, ctx: ToolContext): Promise<TicketRoute> {
    const line = { event: "ticket.route", tenantId: ctx.tenantId, ticketId: ctx.ticketId };
    try {
      const triage = await this.deps.triager.triage(ticket);
      const route = chooseTicketRoute(triage);
      // Le NOMBRE de demandes restantes, pas leur texte : il vient du message du client.
      this.deps.logger.info({ ...line, route, category: triage.category, remaining: triage.remaining.length }, "Ticket aiguillé");
      return route;
    } catch (err) {
      // Le tri est une optimisation : s'il échoue, on ne bloque pas Alice.
      this.deps.logger.warn({ ...line, route: "agent", err }, "Tri en échec : ticket confié à l'agent");
      return "agent";
    }
  }
}