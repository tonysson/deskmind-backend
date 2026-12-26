import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider } from "../llm/llm-provider.js";
import { TICKET_CATEGORIES, type TicketTriage } from "../policies/ticket-route.js";
import { buildTicketSummaryMessage } from "../prompts/ticket-summary.js";
import { TRIAGE_TICKET_SYSTEM } from "../prompts/triage-ticket.js";
import type { Ticket } from "../types/ticket.js";

// L'ORDRE compte : le LLM écrit dans l'ordre du schéma. Il choisit la catégorie, puis il cherche ce qu'elle ne règle pas.
const outputSchema = z.strictObject({
  category: z.enum(TICKET_CATEGORIES).describe("double_charge si le client dit avoir payé plusieurs fois la même chose, sinon other"),
  remaining: z.array(z.string()).describe("Ce que le client attendrait encore APRÈS le remboursement du double prélèvement. [] si rien, et toujours [] pour other"),
});
const OUTPUT_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(outputSchema) };
delete OUTPUT_JSON_SCHEMA.$schema;

// 6.2a : un ticket → sa catégorie, et ce qu'elle ne règle pas. Un seul appel au LLM, aucun outil, aucune base.
export class TicketTriager {
  constructor(private readonly llm: LlmProvider) {}

  async triage(ticket: Ticket): Promise<TicketTriage> {
    const response = await this.llm.complete({
      operation: "ticket.triage",
      system: TRIAGE_TICKET_SYSTEM,
      // La même mise en forme que le résumé : cartes et mots de passe masqués, ticket trop long coupé.
      messages: [{ role: "user", content: buildTicketSummaryMessage(ticket) }],
      maxTokens: 1000,
      effort: "low",
      outputSchema: OUTPUT_JSON_SCHEMA,
    });
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Tri coupé (stopReason=${response.stopReason})`);
    }
    return parse(response.text);
  }
}

function parse(text: string): TicketTriage {
  try {
    return outputSchema.parse(JSON.parse(text));
  } catch {
    throw new LlmError("invalid_output", "Tri hors format");
  }
}