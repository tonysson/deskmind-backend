import type { CookieOptions, Request, Response } from "express";
import { ForbiddenError } from "../errors.js";

// 8.2b : les réglages du cookie de session, à UN seul endroit.
export class SessionCookie {
  readonly origin: string; // l'adresse du front, par exemple http://localhost:5173
  private readonly name: string;
  private readonly options: CookieOptions;

  constructor(appUrl: string) {
    this.origin = new URL(appUrl).origin;
    const https = this.origin.startsWith("https:");
    // « __Host- » : le navigateur refuse ce cookie s'il n'est pas en HTTPS, ou s'il vient d'un sous-domaine.
    this.name = https ? "__Host-deskmind" : "deskmind";
    this.options = {
      httpOnly: true, // illisible en JavaScript : un script malveillant ne peut pas l'emporter
      secure: https, // jamais envoyé en clair
      sameSite: "lax", // pas envoyé par un formulaire posé sur un autre site
      path: "/",
    };
  }

  read(req: Request): string | undefined {
    const value: unknown = req.cookies?.[this.name];
    return typeof value === "string" ? value : undefined;
  }

  write(res: Response, token: string, maxAgeSeconds: number): void {
    res.cookie(this.name, token, { ...this.options, maxAge: maxAgeSeconds * 1000 });
  }

  clear(res: Response): void {
    res.clearCookie(this.name, this.options);
  }

  // Anti-CSRF. Le navigateur joint le cookie TOUT SEUL : il faut donc vérifier d'où part la demande.
  // « Origin » est écrit par le navigateur ; la page qui appelle ne peut pas le falsifier.
  assertSameOrigin(req: Request): void {
    if (req.method === "GET" || req.method === "HEAD") return; // ne changent rien
    if (req.header("origin") !== this.origin) throw new ForbiddenError("Requête refusée : elle ne vient pas de DeskMind");
  }
}