import type { RequestHandler, Response } from "express";
import type { AuthContext } from "../auth/auth-context.js";
import type { TokenVerifier } from "../auth/jwt.js";
import { UnauthorizedError } from "../errors.js";
import { currentContext } from "../observability/request-context.js";

export function authenticate(verifier: TokenVerifier): RequestHandler {
  return async (req, res, next) => {
    const header = req.header("authorization") ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) throw new UnauthorizedError("Jeton manquant");

    const auth = await verifier.verify(token);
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