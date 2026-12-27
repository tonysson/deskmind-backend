import type { Request, Response } from "express";
import { z } from "zod";
import type { SessionCookie } from "../http/session-cookie.js";
import type { Logger } from "../observability/logger.js";
import { SESSION_TTL_SECONDS, type LoginService } from "../services/login-service.js";

const ATTEMPT_COOKIE = "deskmind_login";
const attemptSchema = z.object({ state: z.string(), nonce: z.string(), codeVerifier: z.string() });

export function createAuthController(deps: { loginService: LoginService; sessionCookie: SessionCookie; logger: Logger }) {
  const { loginService, sessionCookie, logger } = deps;
  const attemptOptions = { httpOnly: true, sameSite: "lax", secure: sessionCookie.origin.startsWith("https:"), path: "/" } as const;
  const toLogin = (res: Response, error: string) => res.redirect(`${sessionCookie.origin}/login?error=${error}`);

  return {
    // 1. Départ : on garde la moitié secrète dans un cookie, et on envoie Alice chez Auth0.
    login: async (_req: Request, res: Response) => {
      try {
        const { url, attempt } = await loginService.start();
        res.cookie(ATTEMPT_COOKIE, JSON.stringify(attempt), { ...attemptOptions, maxAge: 10 * 60 * 1000 });
        res.redirect(url);
      } catch (err) {
        logger.error({ event: "auth.failed", err }, "fournisseur d'identité injoignable");
        toLogin(res, "unavailable");
      }
    },

    // 2. Retour : Auth0 renvoie Alice ici, avec un code à usage unique.
    callback: async (req: Request, res: Response) => {
      const attempt = attemptSchema.safeParse(parseJson(req.cookies?.[ATTEMPT_COOKIE]));
      res.clearCookie(ATTEMPT_COOKIE, attemptOptions); // une tentative ne sert qu'une fois
      if (!attempt.success) return toLogin(res, "expired"); // plus de 10 minutes, ou retour sans départ
      try {
        const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
        const result = await loginService.finish(query, attempt.data);
        if (!result.ok) return toLogin(res, result.reason);
        sessionCookie.write(res, result.sessionToken, SESSION_TTL_SECONDS);
        res.redirect(sessionCookie.origin);
      } catch (err) {
        logger.warn({ event: "auth.failed", err }, "connexion refusée");
        toLogin(res, "failed");
      }
    },

    // POST, jamais GET : sinon, une simple image sur un autre site déconnecterait Alice.
    logout: async (req: Request, res: Response) => {
      sessionCookie.assertSameOrigin(req);
      const logoutUrl = await loginService.logout(sessionCookie.read(req));
      sessionCookie.clear(res);
      res.json({ logoutUrl }); // le front y emmène le navigateur, pour fermer aussi la session chez Auth0
    },
  };
}

function parseJson(value: unknown): unknown {
  try {
    return typeof value === "string" ? JSON.parse(value) : undefined;
  } catch {
    return undefined;
  }
}