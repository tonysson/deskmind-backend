import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import type { ConversationOwner, ConversationRepository, ExchangeRef, Feedback, KeysetQuery, NewExchange, RecentOptions } from "../src/repositories/conversation-repository.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AskService } from "../src/services/ask-service.js";
import { ConversationService } from "../src/services/conversation-service.js";
import { StandaloneQuestionWriter } from "../src/services/standalone-question-writer.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import type { KnowledgeChunk } from "../src/types/knowledge.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { StubRetriever } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";
const plans: KnowledgeChunk = {
  id: "factura/plans#1", documentId: "factura/plans", tenantId: "factura", audience: "public", trust: "trusted",
  title: "Plans", section: "Comparatif", text: "Pro : 39 € par mois.",
};

class MemoryConversations implements ConversationRepository {
  exchanges: (NewExchange & ConversationOwner)[] = [];
  broken = false;
  async belongsTo(id: string, owner: ConversationOwner) {
    return this.exchanges.some((e) => e.conversationId === id && e.tenantId === owner.tenantId && e.userId === owner.userId);
  }
  async append(owner: ConversationOwner, exchange: NewExchange) {
    if (this.broken) throw new Error("base injoignable");
    this.exchanges.push({ ...exchange, tenantId: owner.tenantId, userId: owner.userId });
  }
  async recent(id: string, { scope, limit }: RecentOptions) {
    return this.exchanges.filter((e) => e.conversationId === id && (scope === "all" || e.scope === "public")).slice(-limit);
  }
  // 5.9c : la pagination elle-même est testée sur le vrai PostgreSQL. Ici, on vérifie ce que le service demande.
  readonly queries: (ConversationOwner & KeysetQuery)[] = [];
  async listByOwner(owner: ConversationOwner, query: KeysetQuery) {
    this.queries.push({ tenantId: owner.tenantId, userId: owner.userId, ...query });
    return { items: [], nextKey: { sortKey: "2026-12-23 04:00:00.000123+00", id: "0b0f3c52-7a53-4c34-9d8e-0d8b0f1c2d3e" } };
  }
  async listExchanges(id: string) {
    const items = this.exchanges.filter((e) => e.conversationId === id).map((e) => ({ ...e, feedback: this.feedback.get(e.id) ?? null, createdAt: "2026-12-23T04:00:00.000Z" }));
    return { items, nextKey: null };
  }
  async delete(id: string, owner: ConversationOwner) {
    const own = await this.belongsTo(id, owner);
    if (own) this.exchanges = this.exchanges.filter((e) => e.conversationId !== id);
    return own;
  }
  readonly feedback = new Map<string, Feedback>();
  async saveFeedback({ conversationId, exchangeId }: ExchangeRef, owner: ConversationOwner, feedback: Feedback) {
    const own = await this.belongsTo(conversationId, owner);
    if (own) this.feedback.set(exchangeId, feedback);
    return own;
  }
  async deleteFeedback({ exchangeId }: ExchangeRef) {
    this.feedback.delete(exchangeId);
  }
}

// rewrites : ce que le LLM de la 5.9b répond, appel après appel. Un LLM à part : on compte ses appels séparément.
function setup(rewrites: string[] = []) {
  const logger = pino({ level: "silent" });
  const answer = "39 € par mois [factura/plans#1].";
  const llm = new FakeLlmProvider([answer, answer, answer]);
  const rewriteLlm = new FakeLlmProvider(rewrites);
  const conversations = new MemoryConversations();
  const usual = new StubRetriever([plans]); // 7.3 : le chemin habituel (avec réécriture)…
  const followUp = new StubRetriever([plans]); // … et celui des questions complétées (sans)
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: new AskService(usual, llm, llm),
    followUpAskService: new AskService(followUp, llm, llm),
    conversationService: new ConversationService(conversations, logger, new StandaloneQuestionWriter(rewriteLlm)),
    agentService: unusedAgentService(),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger,
  });
  const ask = async (body: object, userId = "agent-1", tenantId = "factura") => {
    const token = await signDevToken(SECRET, { tenantId, userId, role: "agent" });
    const res = await request(app).post("/ask").set({ Authorization: `Bearer ${token}` }).send(body);
    const events = res.text.split("\n\n").filter((c) => c.startsWith("data: ")).map((c) => JSON.parse(c.slice(6)));
    return { status: res.status, done: events.at(-1) };
  };
  const get = async (path: string, userId = "agent-1") => {
    const token = await signDevToken(SECRET, { tenantId: "factura", userId, role: "agent" });
    return request(app).get(path).set({ Authorization: `Bearer ${token}` });
  };
  const remove = async (id: string, userId = "agent-1") => {
    const token = await signDevToken(SECRET, { tenantId: "factura", userId, role: "agent" });
    return request(app).delete(`/conversations/${id}`).set({ Authorization: `Bearer ${token}` });
  };
  const rate = async (ids: { conversationId: string; exchangeId: string }, body: object | null, userId = "agent-1") => {
    const token = await signDevToken(SECRET, { tenantId: "factura", userId, role: "agent" });
    const path = `/conversations/${ids.conversationId}/exchanges/${ids.exchangeId}/feedback`;
    const req = body ? request(app).put(path).send(body) : request(app).delete(path); // null = retirer son avis
    return (await req.set({ Authorization: `Bearer ${token}` })).status;
  };
  return { ask, get, remove, rate, conversations, llm, rewriteLlm, usual, followUp };
}

describe("historique de /ask (5.9a)", () => {
  it("sans conversationId : une conversation commence, son id revient dans le done ; avec : elle continue", async () => {
    const { ask, conversations } = setup();

    const first = await ask({ question: "Combien coûte le plan Pro ?" });
    const second = await ask({ question: "Et le support ?", conversationId: first.done.conversationId });

    expect(second.done.conversationId).toBe(first.done.conversationId);
    expect(second.done.exchangeId).not.toBe(first.done.exchangeId);
    expect(conversations.exchanges).toMatchObject([
      { tenantId: "factura", userId: "agent-1", question: "Combien coûte le plan Pro ?", scope: "all", answered: true },
      { question: "Et le support ?" },
    ]);
  });

  it("la conversation d'un collègue, ou d'un autre tenant → 404, sans appel au LLM", async () => {
    const { ask, llm } = setup();
    const { conversationId } = (await ask({ question: "Combien coûte le plan Pro ?" })).done;
    const calls = llm.calls.length;

    expect((await ask({ question: "Et en annuel ?", conversationId }, "agent-2")).status).toBe(404);
    expect((await ask({ question: "Et en annuel ?", conversationId }, "agent-1", "stocky")).status).toBe(404);
    expect(llm.calls).toHaveLength(calls);
  });

  it("un conversationId mal formé → 400", async () => {
    expect((await setup().ask({ question: "Et en annuel ?", conversationId: "1 OR 1=1" })).status).toBe(400);
  });

  it("une carte dans la question est MASQUÉE avant d'être rangée (question et titre)", async () => {
    const { ask, conversations } = setup();
    await ask({ question: "Débité deux fois sur la carte 4111 1111 1111 1111 ?" });
    expect(JSON.stringify(conversations.exchanges)).not.toContain("4111 1111");
    expect(conversations.exchanges[0]?.title).toContain("•••• 1111");
  });

  it("historique en panne → la réponse arrive quand même, sans id de conversation", async () => {
    const { ask, conversations } = setup();
    conversations.broken = true;
    const { done } = await ask({ question: "Combien coûte le plan Pro ?" });
    expect(done).toMatchObject({ type: "done", answered: true });
    expect(done).not.toHaveProperty("conversationId");
  });
});

describe("questions de suivi (5.9b)", () => {
  const FULL = "Quel est le délai de remboursement après une résiliation en Business ?";
  const first = { question: "Quel est le délai de remboursement après une résiliation en Pro ?" };

  it("la recherche et la réponse reçoivent la question COMPLÈTE ; l'historique garde ce que l'utilisateur a tapé", async () => {
    const { ask, conversations, llm, rewriteLlm } = setup([JSON.stringify({ needsContext: true, language: "français", question: FULL })]);
    const { conversationId } = (await ask(first)).done;
    expect(rewriteLlm.calls).toHaveLength(0); // 1re question : rien à relire, rien à payer

    const { done } = await ask({ question: "et en business ?", conversationId });

    expect(rewriteLlm.calls[0]?.messages[0]?.content).toContain(first.question);
    expect(llm.calls.at(-1)?.messages[0]?.content).toContain(`<question>${FULL}</question>`);
    expect(done.understoodAs).toBe(FULL);
    expect(conversations.exchanges[1]).toMatchObject({ question: "et en business ?", understoodAs: FULL }); // 5.9d-3 : les deux, pour l'admin
    expect(conversations.exchanges[0]?.understoodAs).toBeNull();
  });

  it("question « public » : un échange qui a pu lire l'interne n'est PAS relu", async () => {
    const { ask, rewriteLlm } = setup();
    const { conversationId } = (await ask({ ...first, scope: "all" })).done;
    const { done } = await ask({ question: "et en business ?", scope: "public", conversationId });
    expect(rewriteLlm.calls).toHaveLength(0);
    expect(done).not.toHaveProperty("understoodAs");
  });

  it("« merci ! » : le LLM dit que le contexte est inutile → le message tel quel, quoi qu'il ait écrit", async () => {
    const { ask, llm } = setup([JSON.stringify({ needsContext: false, language: "français", question: first.question })]);
    const { conversationId } = (await ask(first)).done;
    const { done } = await ask({ question: "merci !", conversationId });
    expect(llm.calls.at(-1)?.messages[0]?.content).toContain("<question>merci !</question>");
    expect(done).not.toHaveProperty("understoodAs");
  });

  it("7.3 : complétée → le chemin sans réécriture ; recopiée telle quelle → le chemin habituel", async () => {
    const { ask, usual, followUp } = setup([
      JSON.stringify({ needsContext: true, language: "français", question: FULL }),
      JSON.stringify({ needsContext: false, language: "français", question: first.question }),
    ]);
    const { conversationId } = (await ask(first)).done;
    expect([usual.filters.length, followUp.filters.length]).toEqual([1, 0]);
    await ask({ question: "et en business ?", conversationId });
    expect([usual.filters.length, followUp.filters.length]).toEqual([1, 1]);
    expect(followUp.filters[0]).toEqual(usual.filters[0]); // les mêmes droits sur les deux chemins
    await ask({ question: "merci !", conversationId });
    expect([usual.filters.length, followUp.filters.length]).toEqual([2, 1]);
  });

  it("réécriture hors format → la question brute, et une réponse quand même", async () => {
    const { ask, llm } = setup(["désolé, je ne peux pas"]);
    const { conversationId } = (await ask(first)).done;
    const { done } = await ask({ question: "et en business ?", conversationId });
    expect(done.answered).toBe(true);
    expect(llm.calls.at(-1)?.messages[0]?.content).toContain("<question>et en business ?</question>");
  });

  it("une carte dans la question de suivi : pas de réécriture, et le masquage est toujours signalé", async () => {
    const { ask, rewriteLlm } = setup();
    const { conversationId } = (await ask(first)).done;
    const { done } = await ask({ question: "et avec la carte 4111 1111 1111 1111 ?", conversationId });
    expect(rewriteLlm.calls).toHaveLength(0);
    expect(done.redactions).toEqual(["card"]);
  });
});

describe("relire ses conversations (5.9c)", () => {
  it("la liste est celle du JETON, et le curseur renvoyé sert à demander la suite", async () => {
    const { get, conversations } = setup();
    const page1 = await get("/conversations?userId=agent-2"); // un userId dans l'URL ne change rien
    const page2 = await get(`/conversations?limit=5&after=${page1.body.nextCursor}`);

    expect([page1.status, page2.status]).toEqual([200, 200]);
    expect(conversations.queries).toMatchObject([
      { tenantId: "factura", userId: "agent-1", limit: 20, after: null },
      { userId: "agent-1", limit: 5, after: { sortKey: "2026-12-23 04:00:00.000123+00" } },
    ]);
  });

  it("curseur abîmé, limite trop grande, id mal formé → 400", async () => {
    const { get } = setup();
    const forged = Buffer.from('["2026-12-23","pas-un-uuid"]').toString("base64url");
    for (const path of ["/conversations?after=abc", `/conversations?after=${forged}`, "/conversations?limit=1000", "/conversations/1/exchanges"]) {
      expect((await get(path)).status, path).toBe(400);
    }
  });

  it("les échanges : les miens → 200, ceux d'un collègue → 404", async () => {
    const { ask, get } = setup();
    const { conversationId } = (await ask({ question: "Combien coûte le plan Pro ?" })).done;
    const path = `/conversations/${conversationId}/exchanges`;

    expect((await get(path)).body.items).toMatchObject([{ question: "Combien coûte le plan Pro ?" }]);
    expect((await get(path, "agent-2")).status).toBe(404);
  });
});

describe("supprimer une conversation (5.9c-4)", () => {
  it("la mienne → 204, puis elle n'existe plus : ni à relire, ni à continuer, ni à supprimer", async () => {
    const { ask, get, remove } = setup();
    const { conversationId } = (await ask({ question: "Combien coûte le plan Pro ?" })).done;

    expect((await remove(conversationId)).status).toBe(204);

    expect((await get(`/conversations/${conversationId}/exchanges`)).status).toBe(404);
    expect((await ask({ question: "Et en annuel ?", conversationId })).status).toBe(404);
    expect((await remove(conversationId)).status).toBe(404);
  });

  it("celle d'un collègue → 404, et elle est toujours là", async () => {
    const { ask, remove, conversations } = setup();
    const { conversationId } = (await ask({ question: "Combien coûte le plan Pro ?" })).done;
    expect((await remove(conversationId, "agent-2")).status).toBe(404);
    expect(conversations.exchanges).toHaveLength(1);
  });

  it("un id mal formé → 400", async () => {
    expect((await setup().remove("1")).status).toBe(400);
  });
});

describe("👍 / 👎 (5.9d)", () => {
  it("noter, changer d'avis, retirer : la conversation relue montre toujours le dernier état", async () => {
    const { ask, get, rate } = setup();
    const { done } = await ask({ question: "Combien coûte le plan Pro ?" });
    const seen = async () => (await get(`/conversations/${done.conversationId}/exchanges`)).body.items[0].feedback;

    expect(await seen()).toBeNull();
    expect(await rate(done, { rating: "up" })).toBe(204);
    expect(await seen()).toEqual({ rating: "up", reason: null, comment: null });
    expect(await rate(done, { rating: "down", reason: "outdated", comment: "  Le prix a changé " })).toBe(204);
    expect(await seen()).toEqual({ rating: "down", reason: "outdated", comment: "Le prix a changé" });
    expect(await rate(done, null)).toBe(204);
    expect(await rate(done, null)).toBe(204); // déjà retiré : pas une erreur
    expect(await seen()).toBeNull();
  });

  it("une carte dans le commentaire est MASQUÉE avant d'être rangée", async () => {
    const { ask, rate, conversations } = setup();
    const { done } = await ask({ question: "Combien coûte le plan Pro ?" });
    await rate(done, { rating: "down", comment: "Le client a payé avec 4111 1111 1111 1111" });
    expect(conversations.feedback.get(done.exchangeId)?.comment).toContain("•••• 1111");
    expect(conversations.feedback.get(done.exchangeId)?.comment).not.toContain("4111 1111");
  });

  it("la réponse d'un collègue → 404", async () => {
    const { ask, rate, conversations } = setup();
    const { done } = await ask({ question: "Combien coûte le plan Pro ?" });
    expect(await rate(done, { rating: "down" }, "agent-2")).toBe(404);
    expect(conversations.feedback.size).toBe(0);
  });

  it("raison inconnue, 👍 avec une raison, commentaire trop long, id mal formé → 400", async () => {
    const { ask, rate } = setup();
    const { done } = await ask({ question: "Combien coûte le plan Pro ?" });
    expect(await rate(done, { rating: "down", reason: "nul" })).toBe(400);
    expect(await rate(done, { rating: "up", reason: "incorrect" })).toBe(400);
    expect(await rate(done, { rating: "down", comment: "a".repeat(501) })).toBe(400);
    expect(await rate({ ...done, exchangeId: "1" }, { rating: "up" })).toBe(400);
  });
});