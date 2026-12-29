import type { ToolContext } from "../agent/tools/tool.js";
import type { ToolRegistry } from "../agent/tools/tool-registry.js";
import type { BillingClient } from "../clients/billing-client.js";
import type { CrmClient } from "../clients/crm-client.js";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider, LlmUsage } from "../llm/llm-provider.js";
import type { Logger } from "../observability/logger.js";
import { type OutputFlag, guardOutput } from "../policies/output-policy.js";
import { computeRefund } from "../policies/refund-policy.js";
import { buildDoubleChargeAnswerMessage, doubleChargeAnswerSystem } from "../prompts/double-charge-answer.js";
import type { Ticket } from "../types/ticket.js";
import type { AgentToolCall } from "./agent-service.js";
import { removeDraftReferences } from "../policies/client-draft.js";

// Pourquoi le workflow s'est retiré, SANS rien créer. Le ticket ira à l'agent (6.2c).
export type NotApplicableReason = "no_customer" | "no_duplicate" | "several_duplicates";

export type DoubleChargeResult =
  // 6.2c : toolCall, usage et outputFlags permettent à l'écran du ticket d'afficher la même trace qu'avec l'agent.
  | ({ status: "done"; invoiceId: string; toolCall: AgentToolCall } & WrittenAnswer)
  | { status: "not_applicable"; reason: NotApplicableReason };

interface WrittenAnswer {
  answer: string;
  usage: Pick<LlmUsage, "inputTokens" | "outputTokens">;
  outputFlags: OutputFlag[]; // ce que le contrôle de sortie a retiré
}

export interface DoubleChargeWorkflowDeps {
  billing: BillingClient;
  crm: CrmClient;
  tools: ToolRegistry; // pour proposeRefund : la même demande, avec les mêmes contrôles, que celle de l'agent
  llm: LlmProvider;
  logger: Logger;
  today: () => string;
  tenantName: (tenantId: string) => string | Promise<string>;
}

// 6.2b : le double prélèvement, étape par étape. L'ORDRE est écrit ici, le LLM ne le choisit pas.
export class DoubleChargeWorkflow {
  constructor(private readonly deps: DoubleChargeWorkflowDeps) {}

  async run(ticket: Ticket, ctx: ToolContext): Promise<DoubleChargeResult> {
    const result = await this.runSteps(ticket, ctx);
    this.deps.logger.info(
      {
        event: "workflow.double_charge", tenantId: ctx.tenantId, ticketId: ctx.ticketId, status: result.status,
        ...(result.status === "not_applicable" ? { reason: result.reason } : {}),
      },
      "Workflow terminé",
    );
    return result;
  }

  private async runSteps(ticket: Ticket, ctx: ToolContext): Promise<DoubleChargeResult> {
    // 1. LIRE (code) : les deux lectures sont indépendantes, donc en parallèle.
    if (!ctx.customerId) return { status: "not_applicable", reason: "no_customer" };
    const [account, invoices] = await Promise.all([
      this.deps.crm.getAccount(ctx.tenantId, ctx.customerId),
      this.deps.billing.listInvoices(ctx.tenantId, ctx.customerId, { limit: 24 }),
    ]);
    if (!account) return { status: "not_applicable", reason: "no_customer" };

    // 2. TROUVER LE DOUBLON (code) : la règle des CGV, essayée sur chaque facture.
    const today = this.deps.today();
    const duplicates = invoices
      .map((invoice) => computeRefund({ invoice, otherInvoices: invoices, account, reason: "double_charge", today }))
      .filter((refund) => refund.eligible);
    const [duplicate] = duplicates;
    if (!duplicate) return { status: "not_applicable", reason: "no_duplicate" };
    if (duplicates.length > 1) return { status: "not_applicable", reason: "several_duplicates" };

    // 3. CRÉER LA DEMANDE (code) : un humain la validera. Relancer le workflow n'en crée pas une deuxième.
    const { invoiceId, rule, explanation } = duplicate;
    const name = "proposeRefund";
    const input = { invoiceId, reason: "double_charge" };
    const started = performance.now();
    const proposal = await this.deps.tools.run({ id: "workflow", name, input }, ctx);
    if (proposal.isError) throw new Error(`proposeRefund en échec : ${proposal.content}`);
    const toolCall: AgentToolCall = { turn: 1, name, input, output: proposal.content, isError: false, durationMs: Math.round(performance.now() - started) };

    // 4. RÉDIGER (LLM) : aucun outil, seulement le ticket et les faits.
    const facts = { invoiceId, rule, explanation, proposal: JSON.parse(proposal.content) as unknown };
    return { status: "done", invoiceId, toolCall, ...(await this.write(ticket, ctx, facts)) };
  }

  private async write(ticket: Ticket, ctx: ToolContext, facts: unknown): Promise<WrittenAnswer> {
    const response = await this.deps.llm.complete({
      operation: "workflow.double_charge",
      system: doubleChargeAnswerSystem(await this.deps.tenantName(ctx.tenantId)),
      messages: [{ role: "user", content: buildDoubleChargeAnswerMessage(ticket, facts) }],
      maxTokens: 2000,
      effort: "low",
    });
    const text = response.text.trim();
    if (response.stopReason !== "end_turn" || text === "") {
      throw new LlmError("invalid_output", `Rédaction inutilisable (stopReason=${response.stopReason})`);
    }
    const guarded = guardOutput(text, ctx.tenantId); // le même contrôle de sortie que l'agent
    const { inputTokens, outputTokens } = response.usage;
    return { answer: removeDraftReferences(guarded.text), usage: { inputTokens, outputTokens }, outputFlags: guarded.flags };
  }
}