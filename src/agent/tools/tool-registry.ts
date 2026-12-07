import { z } from "zod";
import type { LlmToolCall, LlmToolDefinition } from "../../llm/llm-provider.js";
import type { Logger } from "../../observability/logger.js";
import { ToolError, type Tool, type ToolContext } from "./tool.js";

// Ce qui repart vers le modèle dans le bloc tool_result.
export interface ToolOutcome {
  content: string;
  isError: boolean;
}

export interface ToolRegistryOptions {
  logger: Logger;
  timeoutMs?: number;
}

// io: "input" : on décrit ce que le modèle doit ENVOYER. Un champ avec .default() devient donc facultatif
// (en mode "output", par défaut, zod le marquerait obligatoire, puisqu'il est toujours présent APRÈS validation).
function toInputSchema(schema: z.ZodType): Record<string, unknown> {
  const json: Record<string, unknown> = z.toJSONSchema(schema, { io: "input" });
  delete json.$schema;
  return json;
}

function errorOutcome(error: string, extra: Record<string, unknown> = {}): ToolOutcome {
  return { content: JSON.stringify({ error, ...extra }), isError: true };
}

// Le SEUL point de passage entre une proposition du modèle et l'exécution d'un outil.
// Tout appel suit le même chemin : outil connu ? arguments valides ? exécution bornée dans le temps, journalisée.
export class ToolRegistry {
  private readonly tools: Map<string, Tool>;
  private readonly logger: Logger;
  private readonly timeoutMs: number;

  constructor(tools: Tool[], options: ToolRegistryOptions) {
    this.tools = new Map(tools.map((t) => [t.name, t]));
    if (this.tools.size !== tools.length) throw new Error("Deux outils portent le même nom");
    this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  // Le menu envoyé au modèle.
  definitions(): LlmToolDefinition[] {
    return [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, inputSchema: toInputSchema(t.args) }));
  }

  async run(call: LlmToolCall, ctx: ToolContext): Promise<ToolOutcome> {
    const started = Date.now();
    const outcome = await this.execute(call, ctx);
    // On journalise le nom, la durée et l'issue. PAS les arguments ni le résultat : ils peuvent contenir des données client.
    this.logger.info(
      { event: "tool.call", tool: call.name, tenantId: ctx.tenantId, ticketId: ctx.ticketId, durationMs: Date.now() - started, isError: outcome.isError },
      "Appel d'outil",
    );
    return outcome;
  }

  private async execute(call: LlmToolCall, ctx: ToolContext): Promise<ToolOutcome> {
    const tool = this.tools.get(call.name);
    if (!tool) return errorOutcome("unknown_tool");

    // La proposition du modèle est une ENTRÉE NON FIABLE : on la valide comme un body HTTP.
    const args = tool.args.safeParse(call.input);
    if (!args.success) {
      // On dit au modèle CE QUI ne va pas : il peut corriger son appel au tour suivant.
      return errorOutcome("invalid_arguments", { issues: args.error.issues.map((i) => `${i.path.join(".") || "(racine)"} : ${i.message}`) });
    }

    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(); // l'outil qui écoute son signal arrête son travail
        reject(new ToolError("timeout"));
      }, this.timeoutMs);
    });

    try {
      const result = await Promise.race([tool.execute(args.data, ctx, controller.signal), timeout]);
      return { content: JSON.stringify(result), isError: false };
    } catch (error) {
      if (error instanceof ToolError) return errorOutcome(error.code);
      // Un bug : on le journalise en entier, mais le modèle ne reçoit AUCUN détail (ni message ni stack).
      this.logger.error({ event: "tool.failed", tool: call.name, err: error }, "Outil en échec");
      return errorOutcome("tool_failed");
    } finally {
      clearTimeout(timer);
    }
  }
}