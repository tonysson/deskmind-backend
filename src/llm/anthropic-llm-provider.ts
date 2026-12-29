import Anthropic from "@anthropic-ai/sdk";
import { LlmError } from "./llm-error.js";
import type {
  LlmContentBlock,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  LlmResponse,
  LlmStopReason,
  LlmStreamEvent,
  LlmStreamProvider,
  LlmToolDefinition,
} from "./llm-provider.js";

function toStopReason(reason: string | null): LlmStopReason {
  if (reason === "end_turn") return "end_turn";
  if (reason === "max_tokens") return "max_tokens";
  if (reason === "tool_use") return "tool_use";
  return "other";
}

function toLlmError(error: unknown): LlmError {
  if (error instanceof Anthropic.APIUserAbortError) {
    return new LlmError("aborted", "Appel annulé", { cause: error });
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new LlmError("timeout", "Claude n'a pas répondu à temps", { cause: error });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new LlmError("network", "Connexion à Claude impossible", { cause: error });
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 0;
    if (status === 429) {
      const seconds = Number(error.headers?.get("retry-after"));
      const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
      return new LlmError("rate_limited", error.message, retryAfterMs === undefined ? { cause: error } : { cause: error, retryAfterMs });
    }
    if (status >= 500) return new LlmError("overloaded", error.message, { cause: error });
    if (status === 401 || status === 403) return new LlmError("auth", error.message, { cause: error });
    if (status >= 400) return new LlmError("bad_request", error.message, { cause: error });
  }
  return new LlmError("unknown", error instanceof Error ? error.message : String(error), { cause: error });
}

// --- Traductions NOS types ⇄ types de l'API Anthropic (le seul fichier qui connaît les deux) ---

function toApiBlock(block: LlmContentBlock): Anthropic.ContentBlockParam[] {
  switch (block.type) {
    case "text":
      // 5.7d : le point de cache. L'API met en cache tout ce qui précède, ce bloc compris (5 minutes par défaut).
      return [{ type: "text", text: block.text, ...(block.cache ? { cache_control: { type: "ephemeral" as const } } : {}) }];
    case "image": // 9.2b
      return [{ type: "image", source: { type: "base64", media_type: block.mediaType, data: block.base64 } }];
    case "tool_use":
      return [{ type: "tool_use", id: block.id, name: block.name, input: block.input }];
    case "tool_result":
      return [{ type: "tool_result", tool_use_id: block.toolUseId, content: block.content, ...(block.isError ? { is_error: true } : {}) }];
    case "reasoning":
      // Renvoyé EXACTEMENT comme reçu (sa signature prouve qu'il vient de Claude). La réflexion d'un autre fournisseur est ignorée.
      return block.provider === "anthropic" ? [block.data as Anthropic.ContentBlockParam] : [];
  }
}

function toApiMessage(message: LlmMessage): Anthropic.MessageParam {
  return {
    role: message.role,
    content: typeof message.content === "string" ? message.content : message.content.flatMap(toApiBlock),
  };
}

function toApiTool(tool: LlmToolDefinition): Anthropic.Tool {
  return { name: tool.name, description: tool.description, input_schema: tool.inputSchema as Anthropic.Tool.InputSchema };
}

// Traduit un message complet de l'API vers NOTRE type de réponse.
function toResponse(message: Anthropic.Message): LlmResponse {
  const content: LlmContentBlock[] = [];
  for (const block of message.content) {
    if (block.type === "text") content.push({ type: "text", text: block.text });
    if (block.type === "tool_use") content.push({ type: "tool_use", id: block.id, name: block.name, input: block.input });
    // La réflexion : jamais montrée (son texte est d'ailleurs vide par défaut), mais gardée pour être renvoyée.
    if (block.type === "thinking" || block.type === "redacted_thinking") content.push({ type: "reasoning", provider: "anthropic", data: block });
  }
  return {
    text: content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
    toolCalls: content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : [])),
    content,
    model: message.model,
    stopReason: toStopReason(message.stop_reason),
    usage: toUsage(message.usage),
  };
}

// 5.7d : l'API compte À PART les tokens écrits dans le cache et ceux relus depuis le cache.
// On ne les ajoute que s'ils existent : une réponse sans cache garde exactement la même forme qu'avant.
function toUsage(usage: Anthropic.Usage): LlmResponse["usage"] {
  const write = usage.cache_creation_input_tokens ?? 0;
  const read = usage.cache_read_input_tokens ?? 0;
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    ...(write > 0 ? { cacheWriteTokens: write } : {}),
    ...(read > 0 ? { cacheReadTokens: read } : {}),
  };
}

// effort et format partagent le même objet output_config de l'API : on ne l'envoie que s'il a du contenu.
function outputConfig(request: LlmRequest) {
  const config = {
    ...(request.effort ? { effort: request.effort } : {}),
    ...(request.outputSchema ? { format: { type: "json_schema" as const, schema: request.outputSchema } } : {}),
  };
  return Object.keys(config).length ? { output_config: config } : {};
}

export class AnthropicLlmProvider implements LlmProvider, LlmStreamProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(client: Anthropic, model: string) {
    this.client = client;
    this.model = model;
  }

  private params(request: LlmRequest) {
    return {
      model: this.model,
      max_tokens: request.maxTokens,
      ...(request.system ? { system: request.system } : {}),
      messages: request.messages.map(toApiMessage),
      ...(request.tools?.length ? { tools: request.tools.map(toApiTool) } : {}),
      ...outputConfig(request),
            // 7.4 : le marque-page AUTOMATIQUE. L'API le pose sur le dernier bloc, donc il avance à chaque tour.
      ...(request.cacheConversation ? { cache_control: { type: "ephemeral" as const } } : {}),
    };
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    try {
      return toResponse(await this.client.messages.create(this.params(request)));
    } catch (error) {
      throw toLlmError(error);
    }
  }

  async *stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamEvent> {
    try {
      const stream = this.client.messages.stream(this.params(request), signal ? { signal } : {});
      for await (const event of stream) {
        // On ne garde que les morceaux de TEXTE. La réflexion et le reste ne sont pas montrés à l'utilisateur.
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield { type: "text_delta", text: event.delta.text };
        }
      }
      yield { type: "done", response: toResponse(await stream.finalMessage()) };
    } catch (error) {
      throw toLlmError(error);
    }
  }
}