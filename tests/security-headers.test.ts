import express from "express";
import request from "supertest";
import { expect, it } from "vitest";
import { securityHeaders } from "../src/middlewares/security-headers.js";

it("8.4 : chaque réponse de l'API, même une erreur, interdit tout contenu actif et n'est pas gardée en cache", async () => {
  const app = express();
  app.use(securityHeaders());
  app.get("/ok", (_req, res) => res.json({}));
  for (const path of ["/ok", "/inconnu"]) {
    const { headers } = await request(app).get(path);
    expect(headers["content-security-policy"]).toContain("default-src 'none'");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["cache-control"]).toBe("no-store");
  }
});