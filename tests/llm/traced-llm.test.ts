import { trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { LlmError } from "../../src/llm/llm-error.js";
import type { LlmRequest, LlmResponse, LlmStreamEvent } from "../../src/llm/llm-provider.js";
import { TracedLlmProvider, TracedLlmStreamProvider } from "../../src/llm/traced-llm.js";

const exporter = new InMemorySpanExporter();
const processor = new SimpleSpanProcessor({ exporter });
const sdk = new NodeSDK({ spanProcessors: [processor], instrumentations: [] });
sdk.start();
afterAll(() => sdk.shutdown());
beforeEach(() => exporter.reset());

const request: LlmRequest = { operation: "kb.ask", messages: [{ role: "user", content: "QUESTION-PRIVEE" }], maxTokens: 10 };
const response: LlmResponse = {
  text: "REPONSE-PRIVEE", content: [], toolCalls: [], model: "claude-haiku-5-5", stopReason: "end_turn", usage: { inputTokens: 1_000_000, outputTokens: 0 },
};
// Joue le rôle du span que le SDK d'Anthropic crée pendant l'appel.
const httpCall = () => trace.getTracer("test").startSpan("http").end();
const span = (name: string) => exporter.getFinishedSpans().find((s) => s.name === name);

describe("TracedLlmProvider", () => {
  it("nomme le span d'après l'opération, avec le coût, et range l'appel HTTP dessous", async () => {
    const llm = new TracedLlmProvider({ name: "test", complete: async () => (httpCall(), response) });
    await llm.complete(request);
    await processor.forceFlush();

    expect(span("kb.ask")?.attributes).toMatchObject({ "deskmind.model": "claude-haiku-5-5", "deskmind.cost_usd": 0.1 });
    expect(span("http")?.parentSpanContext?.spanId).toBe(span("kb.ask")?.spanContext().spanId);
    expect(JSON.stringify(span("kb.ask")?.attributes)).not.toContain("PRIVEE");
  });

  it("marque l'échec sans recopier le message, et laisse passer l'erreur", async () => {
    const llm = new TracedLlmProvider({
      name: "test",
      complete: async () => {
        throw new LlmError("rate_limited", "QUESTION-PRIVEE");
      },
    });
    await expect(llm.complete(request)).rejects.toThrow(LlmError);
    await processor.forceFlush();

    expect(span("kb.ask")?.status.code).toBe(2); // SpanStatusCode.ERROR
    expect(JSON.stringify([span("kb.ask")?.attributes, span("kb.ask")?.status])).not.toContain("PRIVEE");
  });
});

describe("TracedLlmStreamProvider", () => {
  let closed = false;
  const streamer = new TracedLlmStreamProvider({
    name: "test",
    async *stream(): AsyncIterable<LlmStreamEvent> {
      closed = false;
      try {
        httpCall();
        yield { type: "text_delta", text: "Bon" };
        httpCall(); // après un yield : c'est là que le contexte se perdrait
        yield { type: "text_delta", text: "jour" };
        yield { type: "done", response };
      } finally {
        closed = true;
      }
    },
  });

  it("garde les appels sous le span pendant tout le flux, et note le premier mot", async () => {
    const received: string[] = [];
    for await (const event of streamer.stream(request)) received.push(event.type);
    await processor.forceFlush();

    expect(received).toEqual(["text_delta", "text_delta", "done"]);
    const parent = span("kb.ask");
    expect(parent?.attributes).toHaveProperty(["deskmind.first_token_ms"]);
    expect(parent?.attributes).toHaveProperty(["deskmind.cost_usd"], 0.1);
    const calls = exporter.getFinishedSpans().filter((s) => s.name === "http");
    expect(calls.map((s) => s.parentSpanContext?.spanId)).toEqual([parent?.spanContext().spanId, parent?.spanContext().spanId]);
  });

  it("ferme le flux et le span quand l'utilisateur part au milieu", async () => {
    const events = streamer.stream(request)[Symbol.asyncIterator]();
    await events.next();
    await events.return?.(); // ce que fait un « break » dans un for await
    await processor.forceFlush();

    expect(closed).toBe(true);
    expect(span("kb.ask")).toBeDefined();
  });
});