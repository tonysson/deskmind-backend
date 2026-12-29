import type { ToolContext } from "../agent/tools/tool.js";
import type { ToolRegistry } from "../agent/tools/tool-registry.js";
import { LlmError } from "../llm/llm-error.js";
import type { LlmEffort, LlmMessage, LlmProvider, LlmRequest, LlmResponse, LlmStreamProvider } from "../llm/llm-provider.js";
import type { Logger } from "../observability/logger.js";
import { type OutputFlag, guardOutput } from "../policies/output-policy.js";
import { PROMPT_INPUT_LIMITS, clipForPrompt } from "../policies/prompt-limits.js";
import { redactSensitive } from "../policies/sensitive-data.js";
import { agentSystem } from "../prompts/agent.js";
import { removeDraftReferences } from "../policies/client-draft.js";

export interface AgentLimits {
  maxTurns: number; // nombre maximum d'appels au LLM pour UN ticket
  maxTotalTokens: number; // budget tokens (entrée + sortie) pour UN ticket
  maxTokensPerTurn: number; // max_tokens de chaque appel (réflexion comprise)
}

export const DEFAULT_AGENT_LIMITS: AgentLimits = { maxTurns: 6, maxTotalTokens: 40_000, maxTokensPerTurn: 2000 };

// Pourquoi la boucle s'est arrêtée. Seul "answered" donne une réponse utilisable.
export type AgentStopReason = "answered" | "max_turns" | "budget_exceeded" | "truncated" | "llm_stopped";

// La trace d'un appel d'outil : pour l'écran (3.4), l'audit et l'éval (3.6).
export interface AgentToolCall {
  turn: number;
  name: string;
  input: unknown;
  output: string;
  isError: boolean;
  durationMs: number;
}

export interface AgentRunResult {
  stopReason: AgentStopReason;
  answer: string | null; // null si la boucle n'a pas abouti : on ne montre JAMAIS une réponse coupée
  toolCalls: AgentToolCall[];
  turns: number;
  usage: { inputTokens: number; outputTokens: number }; // 7.4 : inputTokens = TOUT ce qui est envoyé, relu du cache ou non
  outputFlags: OutputFlag[]; // ce que le contrôle de sortie a retiré ou bloqué dans la réponse
}

// Ce que l'agent raconte PENDANT qu'il travaille : l'écran montre chaque étape, pas un sablier muet.
export type AgentEvent =
  | { type: "status"; status: "thinking"; turn: number } // un appel au LLM part
  // Un morceau de texte du tour en cours (seulement avec un streamer). PROVISOIRE : non contrôlé par
  // guardOutput, et peut n'être qu'un préambule si le tour finit par des appels d'outils. Le done fait foi.
  | { type: "text_delta"; turn: number; text: string }
  | { type: "tool_call"; id: string; turn: number; name: string; input: unknown }
  | { type: "tool_result"; id: string; turn: number; name: string; output: string; isError: boolean; durationMs: number }
  | ({ type: "done" } & AgentRunResult); // fait foi, comme pour /ask

export interface AgentRunInput {
  message: string; // le message du client
  ctx: ToolContext; // qui agit, sur quel ticket, pour quel client : fixé par le serveur
  hasCaptures?: boolean; // 9.2c : le message contient ce qui a été lu dans des captures d'écran
}

export interface AgentServiceOptions {
  logger: Logger;
  limits?: AgentLimits;
  effort?: LlmEffort;
  tenantName?: (tenantId: string) => string | Promise<string>;
  today?: () => string; // injectable pour les tests (et pour rejouer un scénario daté)
  // Facultatif : avec un streamer, chaque tour est appelé en flux et le texte part en text_delta.
  // Sans (scripts, évals), chaque tour est un complete() : même boucle, même résultat.
  streamer?: LlmStreamProvider;
}

// La boucle d'agent : appeler le LLM, exécuter les outils qu'il demande, recommencer, jusqu'à une réponse
// ou une limite. Aucun framework : ~80 lignes qu'on peut lire, tester et déboguer.
export class AgentService {
  private readonly limits: AgentLimits;

  constructor(
    private readonly llm: LlmProvider,
    private readonly tools: ToolRegistry,
    private readonly options: AgentServiceOptions,
  ) {
    this.limits = options.limits ?? DEFAULT_AGENT_LIMITS;
  }

  // Version « résultat complet » (script, éval) : on consomme le flux et on garde le done.
  async run(input: AgentRunInput): Promise<AgentRunResult> {
    for await (const event of this.stream(input)) {
      if (event.type === "done") {
        const { stopReason, answer, toolCalls, turns, usage, outputFlags } = event;
        return { stopReason, answer, toolCalls, turns, usage, outputFlags };
      }
    }
    throw new Error("Flux d'agent terminé sans événement done");
  }

  // La boucle d'agent, racontée événement par événement (route SSE).
  async *stream({ message, ctx }: AgentRunInput, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    const today = this.options.today?.() ?? new Date().toISOString().slice(0, 10);
       const system = agentSystem(today, (await this.options.tenantName?.(ctx.tenantId)) ?? ctx.tenantId);
    // Le message du client est masqué AVANT le 1er appel : ni le LLM, ni les arguments d'outils qu'il
    // proposera, ni la trace ne verront la carte ou le mot de passe.
    const { text: redacted, kinds: redactions } = redactSensitive(message);
    // Puis on borne la taille (3.7g) : le 1er appel passe toujours, quel que soit le budget. Masquer PUIS couper.
    const { text: safeMessage, clipped } = clipForPrompt(redacted, PROMPT_INPUT_LIMITS.ticketSubject + PROMPT_INPUT_LIMITS.ticketBody);
    const messages: LlmMessage[] = [{ role: "user", content: safeMessage }];
    const toolCalls: AgentToolCall[] = [];
    const usage = { inputTokens: 0, outputTokens: 0 };
    let cacheReadTokens = 0; // 7.4 : la part de inputTokens relue depuis le cache, pour le log
    let turns = 0;

    const finish = (stopReason: AgentStopReason, rawAnswer: string | null): AgentEvent => {
      // Le brouillon client sera copié dans un e-mail : on contrôle la réponse comme celle de /ask.
      const guarded = rawAnswer === null ? null : guardOutput(rawAnswer, ctx.tenantId);
      const answer = guarded ? removeDraftReferences(guarded.text) : null; // 9.2d
      const outputFlags = guarded?.flags ?? [];
      // Le résumé du run : ni le message ni la réponse (données client), seulement de quoi surveiller.
      this.options.logger.info(
        {
          event: "agent.run", tenantId: ctx.tenantId, ticketId: ctx.ticketId, stopReason, turns,
          toolCalls: toolCalls.length, outputFlags, redactions, clipped, ...usage, cacheReadTokens,
        },
        "Agent terminé",
      );
      return { type: "done", stopReason, answer, toolCalls, turns, usage, outputFlags };
    };

    while (turns < this.limits.maxTurns) {
      // L'utilisateur a fermé la page : on n'ouvre pas un nouvel appel que personne ne lira.
      if (signal?.aborted) throw new LlmError("aborted", "Agent annulé");
      // Le budget est vérifié AVANT chaque appel : on ne lance pas un appel qu'on ne peut plus se payer.
      if (usage.inputTokens + usage.outputTokens >= this.limits.maxTotalTokens) {
        yield finish("budget_exceeded", null);
        return;
      }

      turns++;
      yield { type: "status", status: "thinking", turn: turns };
      // yield* : les text_delta de callLlm sortent directement de CE générateur, puis on récupère sa valeur de retour.
      const response = yield* this.callLlm(
        {
          operation: "agent.turn",
          system,
          messages,
          tools: this.tools.definitions(),
          maxTokens: this.limits.maxTokensPerTurn,
          cacheConversation: true, // 7.4 : chaque tour renvoie tous les précédents
          ...(this.options.effort ? { effort: this.options.effort } : {}),
        },
        turns,
        signal,
      );
      // 7.4 : avec le cache, l'API répartit l'entrée dans TROIS compteurs. Notre budget veut le total :
      // sans cette somme, la limite de 40 000 tokens ne verrait presque plus rien et ne s'arrêterait plus à temps.
      const read = response.usage.cacheReadTokens ?? 0;
      usage.inputTokens += response.usage.inputTokens + (response.usage.cacheWriteTokens ?? 0) + read;
      cacheReadTokens += read;
      usage.outputTokens += response.usage.outputTokens;
      messages.push({ role: "assistant", content: response.content }); // réflexion comprise, telle quelle

      if (response.stopReason !== "tool_use") {
        const reason: AgentStopReason =
          response.stopReason === "end_turn" ? "answered" : response.stopReason === "max_tokens" ? "truncated" : "llm_stopped";
        yield finish(reason, reason === "answered" ? response.text : null);
        return;
      }

      // On annonce TOUS les appels du tour, puis on les exécute EN PARALLÈLE.
      for (const call of response.toolCalls) yield { type: "tool_call", id: call.id, turn: turns, name: call.name, input: call.input };
      const executed = await Promise.all(
        response.toolCalls.map(async (call) => {
          const started = performance.now();
          const outcome = await this.tools.run(call, ctx);
          return { call, outcome, durationMs: Math.round(performance.now() - started) };
        }),
      );
      for (const { call, outcome, durationMs } of executed) {
        toolCalls.push({ turn: turns, name: call.name, input: call.input, output: outcome.content, isError: outcome.isError, durationMs });
        yield { type: "tool_result", id: call.id, turn: turns, name: call.name, output: outcome.content, isError: outcome.isError, durationMs };
      }
      // Chaque résultat est relié à sa demande par son id, dans l'ordre des demandes.
      messages.push({
        role: "user",
        content: executed.map(({ call, outcome }) => ({ type: "tool_result" as const, toolUseId: call.id, content: outcome.content, isError: outcome.isError })),
      });
    }
    yield finish("max_turns", null);
  }

  // Un tour de LLM : en flux si on a un streamer (les morceaux de texte sortent au fil de l'eau), sinon d'un bloc.
  // Dans les deux cas, on RENVOIE la réponse complète (texte, appels d'outils, réflexion) : la boucle ne change pas.
  private async *callLlm(request: LlmRequest, turn: number, signal?: AbortSignal): AsyncGenerator<AgentEvent, LlmResponse> {
    const streamer = this.options.streamer;
    if (!streamer) return await this.llm.complete(request);
    for await (const event of streamer.stream(request, signal)) {
      if (event.type === "text_delta") yield { type: "text_delta", turn, text: event.text };
      else return event.response;
    }
    throw new LlmError("invalid_output", "Flux LLM terminé sans réponse complète");
  }
}