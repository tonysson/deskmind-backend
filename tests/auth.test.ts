import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { AuthContext } from "../src/auth/auth-context.js";
import { JwtTokenVerifier } from "../src/auth/jwt.js";
import type { IdentityProvider, LoginAttempt } from "../src/clients/identity-provider.js";
import { SessionCookie } from "../src/http/session-cookie.js";
import { FakeLlmProvider } from "../src/llm/fake-llm-provider.js";
import type { ProvenIdentity } from "../src/repositories/user-repository.js";
import { InMemoryTicketRepository } from "../src/repositories/ticket-repository.js";
import { LoginService } from "../src/services/login-service.js";
import { TicketService } from "../src/services/ticket-service.js";
import { TicketSummaryService } from "../src/services/ticket-summary-service.js";
import { TicketSummaryStreamService } from "../src/services/ticket-summary-stream-service.js";
import { unusedAgentService } from "./helpers/agent.js";
import { unusedApprovalService } from "./helpers/approvals.js";
import { unusedAskService } from "./helpers/ask.js";

const ORIGIN = "http://localhost:5173";
const ALICE: AuthContext = { userId: "u-alice", tenantId: "factura", role: "admin" };

function buildApp({ invited = true, appUrl = ORIGIN } = {}) {
  const sessions = new Map<string, AuthContext>(); // empreinte → utilisateur
  const finished: { query: string; attempt: LoginAttempt }[] = [];
  const identityProvider: IdentityProvider = {
    start: async () => ({ url: "https://idp.test/authorize", attempt: { state: "s", nonce: "n", codeVerifier: "v" } }),
    finish: async (query, attempt): Promise<ProvenIdentity> => {
      finished.push({ query, attempt });
      if (query.includes("code=bad")) throw new Error("code refusé");
      return { subject: "idp|1", email: "alice@factura.test", emailVerified: true };
    },
    logoutUrl: async () => "https://idp.test/logout",
  };
  const loginService = new LoginService(
    identityProvider,
    { findForLogin: async () => (invited ? ALICE : null), invite: async () => {} },
    {
      create: async (hash) => void sessions.set(hash, ALICE),
      findUser: async (hash) => sessions.get(hash) ?? null,
      delete: async (hash) => void sessions.delete(hash),
    },
    pino({ level: "silent" }),
  );
  const ticketService = new TicketService(new InMemoryTicketRepository([]));
  const llm = new FakeLlmProvider();
  const app = createApp({
    approvalService: unusedApprovalService(),
    ticketService,
    ticketSummaryService: new TicketSummaryService(ticketService, llm),
    ticketSummaryStreamService: new TicketSummaryStreamService(ticketService, llm),
    askService: unusedAskService(),
    agentService: unusedAgentService(),
    tokenVerifier: new JwtTokenVerifier("secret-de-test-de-plus-de-32-caracteres"),
    logger: pino({ level: "silent" }),
    login: { service: loginService, cookie: new SessionCookie(appUrl) },
  });
  return { app, sessions, finished };
}

// Un « navigateur » : supertest garde les cookies d'une requête à l'autre.
async function connected() {
  const built = buildApp();
  const browser = request.agent(built.app);
  await browser.get("/auth/login").expect(302);
  await browser.get("/auth/callback?code=ok&state=s").expect(302);
  return { ...built, browser };
}

describe("se connecter (8.2b)", () => {
  it("départ : redirige vers le fournisseur, et garde la moitié secrète dans un cookie HttpOnly", async () => {
    const res = await request(buildApp().app).get("/auth/login").expect(302);
    expect(res.headers.location).toBe("https://idp.test/authorize");
    expect(res.headers["set-cookie"]![0]).toMatch(/^deskmind_login=.*HttpOnly; SameSite=Lax/);
  });

  it("retour : ouvre une session, puis /me répond sans jeton", async () => {
    const { browser, finished } = await connected();
    expect(finished[0]).toEqual({ query: "?code=ok&state=s", attempt: { state: "s", nonce: "n", codeVerifier: "v" } });
    const me = await browser.get("/me").expect(200);
    expect(me.body).toMatchObject({ userId: "u-alice", tenantId: "factura", role: "admin" });
  });

  it("la base ne contient que l'empreinte du cookie, jamais le cookie", async () => {
    const { app, sessions } = buildApp();
    const login = await request(app).get("/auth/login");
    const res = await request(app).get("/auth/callback?code=ok&state=s").set("Cookie", login.headers["set-cookie"]![0]!.split(";")[0]!);
    const cookies = res.headers["set-cookie"] as unknown as string[];
    const token = cookies.find((c) => c.startsWith("deskmind="))!.split(";")[0]!.slice("deskmind=".length);
    expect(token.length).toBeGreaterThan(40);
    expect([...sessions.keys()]).toHaveLength(1);
    expect(sessions.has(token)).toBe(false);
  });

  it.each([
    ["personne non invitée", { invited: false }, "?code=ok&state=s", "not_invited"],
    ["code refusé", {}, "?code=bad&state=s", "failed"],
  ])("%s : retour à l'écran de connexion, sans session", async (_name, options, query, error) => {
    const { app, sessions } = buildApp(options);
    const browser = request.agent(app);
    await browser.get("/auth/login");
    const res = await browser.get(`/auth/callback${query}`).expect(302);
    expect(res.headers.location).toBe(`${ORIGIN}/login?error=${error}`);
    expect(sessions.size).toBe(0);
    await browser.get("/me").expect(401);
  });

  it("un retour sans départ (lien piégé) est refusé avant tout échange", async () => {
    const { app, finished } = buildApp();
    const res = await request(app).get("/auth/callback?code=ok&state=s").expect(302);
    expect(res.headers.location).toBe(`${ORIGIN}/login?error=expired`);
    expect(finished).toHaveLength(0);
  });

  it("en HTTPS : cookie Secure et préfixe __Host-", async () => {
    const { app } = buildApp({ appUrl: "https://deskmind.test" });
    const res = await request(app)
      .get("/auth/callback?code=ok&state=s")
      .set("Cookie", `deskmind_login=${encodeURIComponent(JSON.stringify({ state: "s", nonce: "n", codeVerifier: "v" }))}`);
    const cookies = res.headers["set-cookie"] as unknown as string[];
    expect(cookies.find((c) => c.startsWith("__Host-deskmind="))).toMatch(/Path=\/;.*HttpOnly; Secure; SameSite=Lax/);
  });
});

describe("une fois connecté (8.2b)", () => {
  it("CSRF : une écriture venue d'un autre site est refusée, même avec le bon cookie", async () => {
    const { browser } = await connected();
    await browser.post("/ask").set("Origin", "https://pirate.test").send({ question: "Bonjour ?" }).expect(403);
    await browser.post("/ask").send({ question: "Bonjour ?" }).expect(403); // sans Origin non plus
    await browser.post("/ask").set("Origin", ORIGIN).send({ question: "Quels sont les tarifs ?" }).expect(200);
  });

  it("se déconnecter ferme la session tout de suite, et donne l'adresse du fournisseur", async () => {
    const { browser, sessions } = await connected();
    await browser.post("/auth/logout").set("Origin", "https://pirate.test").expect(403);
    const res = await browser.post("/auth/logout").set("Origin", ORIGIN).expect(200);
    expect(res.body).toEqual({ logoutUrl: "https://idp.test/logout" });
    expect(sessions.size).toBe(0);
    await browser.get("/me").expect(401);
  });
});