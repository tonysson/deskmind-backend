import type { Request, RequestHandler, Response } from "express";
import type { AuthContext } from "../auth/auth-context.js";
import type { TokenVerifier } from "../auth/jwt.js";
import { UnauthorizedError } from "../errors.js";
import type { SessionCookie } from "../http/session-cookie.js";
import { currentContext } from "../observability/request-context.js";

// 8.2b : la session d'un navigateur. Absente = seulement des jetons (tests, /mcp).
export interface BrowserSessions {
  cookie: SessionCookie;
  authenticate(sessionToken: string): Promise<AuthContext | null>;
}

// Deux façons d'entrer : un jeton (scripts, assistants MCP) ou un cookie de session (le front).
export function authenticate(verifier: TokenVerifier, sessions?: BrowserSessions): RequestHandler {
  const identify = async (req: Request): Promise<AuthContext> => {
    const [scheme, token] = (req.header("authorization") ?? "").split(" ");
    if (scheme === "Bearer" && token) return verifier.verify(token);

    const sessionToken = sessions?.cookie.read(req);
    if (!sessions || !sessionToken) throw new UnauthorizedError("Jeton manquant");
    sessions.cookie.assertSameOrigin(req);
    const auth = await sessions.authenticate(sessionToken);
    if (!auth) throw new UnauthorizedError("Session expirée");
    return auth;
  };

  return async (req, res, next) => {
    const auth = await identify(req);
    res.locals.auth = auth;

    // On enrichit le contexte : toutes les lignes de log suivantes porteront le tenant et l'utilisateur.
    const context = currentContext();
    if (context) {
      context.tenantId = auth.tenantId;
      context.userId = auth.userId;
    }
    next();
  };
}

// Lecture typée de l'identité posée par le middleware.
export function authOf(res: Response): AuthContext {
  const auth = res.locals.auth as AuthContext | undefined;
  if (!auth) throw new UnauthorizedError("Requête non authentifiée");
  return auth;
}