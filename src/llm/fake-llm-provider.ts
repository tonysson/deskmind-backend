import { LlmError } from "./llm-error.js";
import type {
  LlmContentBlock,
  LlmProvider,
  LlmRequest,
  LlmResponse,
  LlmStopReason,
  LlmStreamEvent,
  LlmStreamProvider,
  LlmToolCall,
} from "./llm-provider.js";

const DEFAULT_TEXT = "Réponse factice";

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// Un tour scripté : du texte (réponse finale) ou des demandes d'outils (le modèle « veut » appeler un outil).
// stopReason : pour simuler une réponse coupée (max_tokens) ou un refus.
export type FakeTurn = string | { text?: string; toolCalls?: LlmToolCall[]; stopReason?: LlmStopReason };

function contentToText(content: string | LlmContentBlock[]): string {
  if (typeof content === "string") return content;
  return content
    .map((b) => (b.type === "text" ? b.text : b.type === "tool_use" ? JSON.stringify(b.input) : b.type === "tool_result" ? b.content : ""))
    .join("\n");
}

export interface FakeLlmOptions {
  delayMs?: number; // pause entre deux morceaux en streaming, pour VOIR l'effet en dev
}

export class FakeLlmProvider implements LlmProvider, LlmStreamProvider {
  readonly name = "fake";
  readonly calls: LlmRequest[] = [];
  private readonly scripted: FakeTurn[];
  private readonly delayMs: number;

  constructor(scripted: FakeTurn[] = [], options: FakeLlmOptions = {}) {
    this.scripted = [...scripted];
    this.delayMs = options.delayMs ?? 0;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    // Une PHOTO de la requête : la boucle d'agent continue de remplir le même tableau messages après l'appel.
    this.calls.push({ ...request, messages: [...request.messages] });
    const turn = this.scripted.shift() ?? DEFAULT_TEXT;
    const text = typeof turn === "string" ? turn : (turn.text ?? "");
    const toolCalls = typeof turn === "string" ? [] : (turn.toolCalls ?? []);
    const content: LlmContentBlock[] = [
      ...(text ? [{ type: "text" as const, text }] : []),
      ...toolCalls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.input })),
    ];
    const parts = request.messages.map((m) => contentToText(m.content));
    if (request.system) parts.unshift(request.system);
    const prompt = parts.join("\n");
    return {
      text,
      toolCalls,
      content,
      model: "fake",
      stopReason: (typeof turn === "string" ? undefined : turn.stopReason) ?? (toolCalls.length > 0 ? "tool_use" : "end_turn"),
      usage: { inputTokens: estimateTokens(prompt), outputTokens: estimateTokens(text) },
    };
  }

  // Même réponse que complete(), mais livrée mot par mot.
  async *stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamEvent> {
    const response = await this.complete(request);
    for (const word of response.text.split(/(?<= )/).filter(Boolean)) {
      if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      if (signal?.aborted) throw new LlmError("aborted", "Appel annulé");
      yield { type: "text_delta", text: word };
    }
    yield { type: "done", response };
  }
}