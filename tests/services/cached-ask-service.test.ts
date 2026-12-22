import { pino } from "pino";
import { describe, expect, it } from "vitest";
import type { AnswerCacheRepository } from "../../src/repositories/answer-cache-repository.js";
import type { SearchFilter } from "../../src/retrieval/retriever.js";
import type { AskResult, AskStreamEvent } from "../../src/services/ask-service.js";
import { type CachedAnswer, CachedAskService } from "../../src/services/cached-ask-service.js";

const INTERNAL: SearchFilter = { tenantId: "factura", audiences: ["public", "internal"] };
const PUBLIC: SearchFilter = { tenantId: "factura", audiences: ["public"] };
const QUESTION = "Combien coûte le plan Pro ?";

class MemoryCache implements AnswerCacheRepository<CachedAnswer> {
  readonly rows = new Map<string, CachedAnswer>();
  async get(key: string) {
    return this.rows.get(key) ?? null;
  }
  async put(key: string, _tenantId: string, answer: CachedAnswer) {
    this.rows.set(key, answer);
  }
}

function setup(result: Partial<AskResult> = {}) {
  const state = { version: "7", price: "39 €", calls: 0, degraded: false, duringAnswer: () => {} };
  const inner = {
    async *stream(): AsyncIterable<AskStreamEvent> {
      state.calls++;
      const answer = `${state.price} [factura/plans#1]`; // lu au moment de la RECHERCHE
      yield { type: "status", status: "searching" };
      state.duringAnswer();
      yield { type: "text_delta", text: answer };
      yield {
        type: "done", answered: true, answer, citations: [], context: ["factura/plans#1"], outputFlags: [], redactions: [],
        model: "claude-haiku-5-5", timings: { retrievalMs: 1500, llmMs: 2000, firstTokenMs: 2500 }, ...result,
      };
    },
  };
  const cache = new MemoryCache();
  const service = new CachedAskService(inner, cache, { current: async () => state.version }, {
    pipeline: "p", ttlSeconds: 60, isDegraded: () => state.degraded, logger: pino({ level: "silent" }),
  });
  const ask = async (question = QUESTION, filter = INTERNAL) => {
    const events: AskStreamEvent[] = [];
    for await (const event of service.stream(question, filter)) events.push(event);
    return events;
  };
  return { state, cache, ask };
}

describe("CachedAskService (5.8b)", () => {
  it("1re fois : calculée ; 2e fois : resservie en UN événement, sans recherche ni LLM", async () => {
    const { state, ask } = setup();

    expect((await ask()).map((e) => e.type)).toEqual(["status", "text_delta", "done"]);
    const second = await ask("combien coûte le plan pro"); // la même question, écrite autrement

    expect(state.calls).toBe(1);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ type: "done", cached: true, answer: "39 € [factura/plans#1]", timings: { retrievalMs: 0, llmMs: 0 } });
  });

  it("PIÈGE 1 : une réponse interne n'est jamais resservie à un public plus restreint", async () => {
    const { state, ask } = setup();
    await ask(QUESTION, INTERNAL);
    await ask(QUESTION, PUBLIC);
    expect(state.calls).toBe(2);
  });

  it("PIÈGE 2 : la documentation change → réponse recalculée", async () => {
    const { state, ask } = setup();
    await ask();
    Object.assign(state, { version: "8", price: "42 €" });
    expect((await ask()).at(-1)).toMatchObject({ answer: "42 € [factura/plans#1]" });
  });

  it("la documentation change PENDANT la réponse → l'ancien prix n'est jamais resservi", async () => {
    const { state, ask } = setup();
    state.duringAnswer = () => Object.assign(state, { version: "8", price: "42 €" });
    await ask(); // répond encore 39 € : la recherche était déjà faite
    const next = (await ask()).at(-1);
    expect(next).toMatchObject({ answer: "42 € [factura/plans#1]" });
    expect(next).not.toHaveProperty("cached");
  });

  it.each([
    ["un « je ne sais pas »", { answered: false }],
    ["une sortie corrigée par le contrôle", { outputFlags: ["external_link"] as unknown as AskResult["outputFlags"] }],
  ])("ne garde pas %s", async (_label, result) => {
    const { cache, ask } = setup(result);
    await ask();
    expect(cache.rows.size).toBe(0);
  });

  it("ne garde pas une réponse calculée en mode dégradé, ni une question avec une donnée sensible", async () => {
    const { state, cache, ask } = setup();
    state.degraded = true;
    await ask();
    state.degraded = false;
    await ask("Ma carte 4111 1111 1111 1111 a été débitée deux fois ?");
    expect(cache.rows.size).toBe(0);
  });

  it("cache en panne (lecture ou écriture) → la réponse arrive quand même", async () => {
    const { cache, ask } = setup();
    cache.put = async () => { throw new Error("disque plein"); };
    expect((await ask()).at(-1)).toMatchObject({ type: "done", answered: true });
    cache.get = async () => { throw new Error("base injoignable"); };
    expect((await ask()).at(-1)).toMatchObject({ type: "done", answered: true });
  });
});