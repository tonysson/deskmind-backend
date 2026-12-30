import { randomUUID } from "node:crypto";
import { pino } from "pino";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "../src/agent/tools/tool-registry.js";
import { createApp } from "../src/app.js";
import type { Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import type { AgentAnswerRepository } from "../src/repositories/agent-answer-repository.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { AgentAnswerService } from "../src/services/agent-answer-service.js";
import { AgentService } from "../src/services/agent-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { unusedAskService } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";
const silent = pino({ level: "silent" });
const answerId = randomUUID();

async function setup(answers: Partial<AgentAnswerRepository> = {}, role: Role = "agent") {
  const repo = {
    save: vi.fn(async () => answerId), rate: vi.fn(async () => true), latest: vi.fn(async () => null), weeklyQuality: vi.fn(async () => []),
    listFlagged: vi.fn(async () => ({ items: [], nextKey: null })), ...answers,
  };
  const ticketService = new TicketService(
    new InMemoryTicketRepository([
      { id: "f1", tenantId: "factura", subject: "Deux paiements", body: "Pourquoi ?", status: "open", priority: null, createdAt: "2026-11-28T09:00:00Z" },
    ]),
  );
  const llm = new FakeLlmProvider(["Réponse proposée"]);
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: unusedAskService(),
    agentService: new AgentService(llm, new ToolRegistry([], { logger: silent }), { logger: silent }),
    agentAnswerService: new AgentAnswerService(repo, silent),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger: silent,
  });
  const headers = { Authorization: `Bearer ${await signDevToken(SECRET, { tenantId: "factura", userId: "alice", role })}` };
  const assist = async () => {
    const { text } = await request(app).post("/tickets/f1/assist").set(headers);
    return JSON.parse(text.trim().split("\n\n").at(-1)!.slice("data: ".length));
  };
  const rate = (body: object, id: string = answerId) => request(app).put(`/tickets/f1/answers/${id}/rating`).set(headers).send(body);
  const latest = () => request(app).get("/tickets/f1/answers/latest").set(headers);
  const quality = () => request(app).get("/tickets/answers/quality").set(headers);
  const flagged = (query = "") => request(app).get(`/tickets/answers/flagged${query}`).set(headers);
  return { repo, assist, rate, latest, quality, flagged };
}

describe("les réponses de l'agent et leur avis (9.5b)", () => {
  it("enregistre la réponse finale et donne son identifiant à l'écran", async () => {
    const { repo, assist } = await setup();
    expect(await assist()).toMatchObject({ type: "done", answer: "Réponse proposée", answerId });
    expect(repo.save).toHaveBeenCalledWith("factura", "f1", "Réponse proposée");
  });

  it("base en panne : la réponse arrive quand même, sans identifiant", async () => {
    const { assist } = await setup({ save: async () => Promise.reject(new Error("base arrêtée")) });
    const done = await assist();
    expect(done).toMatchObject({ type: "done", answer: "Réponse proposée" });
    expect(done).not.toHaveProperty("answerId");
  });

  it("enregistre un 👎 et masque la carte écrite dans le commentaire", async () => {
    const { repo, rate } = await setup();
    expect((await rate({ rating: "down", comment: "Oublie le compte payé avec 4242 4242 4242 4242" })).status).toBe(204);
    expect(repo.rate).toHaveBeenCalledWith("factura", "f1", answerId, { rating: "down", comment: expect.not.stringContaining("4242 4242") });
  });

  it("9.5b-5 : rend la dernière réponse avec son avis, ou null s'il n'y en a pas", async () => {
    const saved = { id: answerId, answer: "Réponse proposée", rating: "down" as const, comment: "Trop long", createdAt: new Date("2026-12-29T08:00:00Z") };
    const { repo, latest } = await setup({ latest: vi.fn(async () => saved) });
    expect((await latest()).body).toEqual({ ...saved, createdAt: "2026-12-29T08:00:00.000Z" });
    expect(repo.latest).toHaveBeenCalledWith("factura", "f1"); // le client vient de la session, jamais de l'adresse
    expect((await (await setup()).latest()).body).toBeNull();
  });

  it("9.5c : un responsable voit les semaines de SON entreprise ; un agent reçoit 403", async () => {
    const weeks = [{ week: "2026-12-28", answers: 40, up: 18, down: 2 }];
    const { repo, quality } = await setup({ weeklyQuality: vi.fn(async () => weeks) }, "team_lead");
    expect((await quality()).body).toEqual(weeks);
    expect(repo.weeklyQuality).toHaveBeenCalledWith("factura");
    expect((await (await setup()).quality()).status).toBe(403);
  });

  it("9.5c-3 : les 👎 page par page ; un agent reçoit 403", async () => {
    const item = { id: answerId, ticketId: "f1", subject: "Deux paiements", answer: "Réponse", comment: "Oublie le 2e compte", ratedAt: new Date("2026-12-29T08:00:00Z") };
    const nextKey = { sortKey: "2026-12-29 08:00:00.123456+00", id: answerId };
    const { repo, flagged } = await setup({ listFlagged: vi.fn(async () => ({ items: [item], nextKey })) }, "admin");

    const first = await flagged("?limit=1");
    expect(first.body.items).toEqual([{ ...item, ratedAt: "2026-12-29T08:00:00.000Z" }]);
    await flagged(`?limit=1&after=${first.body.nextCursor}`); // le curseur rendu ramène exactement au même endroit
    expect(repo.listFlagged).toHaveBeenLastCalledWith("factura", { limit: 1, after: nextKey });

    expect((await flagged("?limit=500")).status).toBe(400);
    expect((await flagged("?after=nimporte-quoi")).status).toBe(400);
    expect((await (await setup()).flagged()).status).toBe(403);
  });

  it("refuse un avis invalide (400) et une réponse introuvable (404)", async () => {
    const { rate } = await setup({ rate: async () => false });
    expect((await rate({ rating: "bof" })).status).toBe(400);
    expect((await rate({ rating: "up", comment: "un 👍 ne s'explique pas" })).status).toBe(400);
    expect((await rate({ rating: "up" }, "pas-un-uuid")).status).toBe(400);
    expect((await rate({ rating: "up" })).status).toBe(404);
  });
});