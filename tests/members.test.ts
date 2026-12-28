import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { Role } from "../src/auth/auth-context.js";
import { JwtTokenVerifier, signDevToken } from "../src/auth/jwt.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import type { Member, MemberRepository } from "../src/repositories/member-repository.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { MemberService } from "../src/services/member-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { unusedAskService } from "./helpers/ask.js";

const SECRET = "secret-de-test-de-plus-de-32-caracteres";

function setup() {
  const rows: (Member & { tenantId: string })[] = [];
  const members: MemberRepository = {
    tenantName: async (id) => ({ factura: "Factura", stocky: "Stocky" })[id] ?? null,
    listPage: async (tenantId) => {
      const items = rows.filter((r) => r.tenantId === tenantId).map(({ tenantId: _t, ...member }) => member);
      return { items, nextKey: null, total: items.length };
    },
    add: async ({ email, tenantId, role }) => {
      if (rows.some((r) => r.email === email)) return null;
      const member = { id: `m${rows.length + 1}`, email, role, connected: false, invitedAt: new Date(0) };
      rows.push({ ...member, tenantId });
      return member;
    },
    remove: async (tenantId, id) => {
      const index = rows.findIndex((r) => r.id === id && r.tenantId === tenantId);
      if (index >= 0) rows.splice(index, 1);
      return index >= 0;
    },
  };
  const logs: string[] = [];
  const logger = pino({ level: "info" }, { write: (line: string) => void logs.push(line) });
  const ticketService = new TicketService(new InMemoryTicketRepository());
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, new FakeLlmProvider()),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, new FakeLlmProvider()),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    memberService: new MemberService(members, logger),
    tokenVerifier: new JwtTokenVerifier(SECRET),
    logger,
  });
  const call = async (method: "get" | "post" | "delete", path: string, body?: object, role: Role = "operator") => {
    const token = await signDevToken(SECRET, { userId: `${role}-1`, tenantId: role === "operator" ? "deskmind" : "factura", role });
    return request(app)[method](`/operator/tenants/${path}`).set("Authorization", `Bearer ${token}`).send(body);
  };
  return { call, rows, logs };
}

describe("/operator/tenants/:tenantId/members (8.5g)", () => {
  it("l'opérateur invite, voit, puis retire une personne ; l'e-mail n'est jamais dans les logs", async () => {
    const { call, logs } = setup();
    const invited = await call("post", "factura/members", { email: "zoe@exemple.fr", role: "admin" });
    expect(invited.status).toBe(201);

    const list = await call("get", "factura/members");
    expect(list.body).toMatchObject({ tenantName: "Factura", total: 1, items: [{ email: "zoe@exemple.fr", role: "admin", connected: false }] });
    expect((await call("get", "stocky/members")).body.items).toEqual([]);

    expect((await call("delete", `stocky/members/${invited.body.id}`)).status).toBe(404); // pas chez ce client
    expect((await call("delete", `factura/members/${invited.body.id}`)).status).toBe(204);
    expect(logs.join()).toContain("member.invited");
    expect(logs.join()).toContain("member.removed");
    expect(logs.join()).not.toContain("zoe@exemple.fr");
  });

  it("personne chez un client n'y a accès, pas même son admin pour sa propre entreprise", async () => {
    const { call, rows } = setup();
    for (const role of ["agent", "team_lead", "head_of_support", "admin"] as const) {
      expect((await call("get", "factura/members", undefined, role)).status).toBe(403);
      expect((await call("post", "factura/members", { email: "x@exemple.fr", role: "admin" }, role)).status).toBe(403);
      expect((await call("delete", "factura/members/m1", undefined, role)).status).toBe(403);
    }
    expect(rows).toEqual([]);
  });

  it("refuse : adresse déjà utilisée, client inconnu, équipe DeskMind, rôle operator, e-mail invalide", async () => {
    const { call, rows } = setup();
    await call("post", "stocky/members", { email: "bob@exemple.fr", role: "agent" });
    expect((await call("post", "factura/members", { email: "bob@exemple.fr", role: "admin" })).status).toBe(409);
    expect((await call("post", "inconnu/members", { email: "a@exemple.fr", role: "agent" })).status).toBe(404);
    expect((await call("post", "deskmind/members", { email: "a@exemple.fr", role: "admin" })).status).toBe(404);
    expect((await call("post", "factura/members", { email: "a@exemple.fr", role: "operator" })).status).toBe(400);
    expect((await call("post", "factura/members", { email: "pas-une-adresse", role: "agent" })).status).toBe(400);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenantId: "stocky", role: "agent" }); // bob n'a pas changé de client
  });
});