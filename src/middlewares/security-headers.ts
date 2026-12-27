import type { RequestHandler } from "express";
import helmet from "helmet";

// 8.4 : les en-têtes de sécurité de l'API. Elle ne renvoie que des DONNÉES, jamais une page : on peut donc tout interdire.
// Les écrans ont leur propre politique, plus ouverte : security-headers.ts, dans le projet front.
export function securityHeaders(): RequestHandler[] {
  return [
    helmet({
      // Si un navigateur ouvrait une réponse comme une page : aucun script, aucune image, aucun cadre.
      contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    }),
    // Tickets, conversations, dépenses : rien ne reste sur le disque du navigateur après la déconnexion.
    (_req, res, next) => {
      res.setHeader("Cache-Control", "no-store");
      next();
    },
  ];
}