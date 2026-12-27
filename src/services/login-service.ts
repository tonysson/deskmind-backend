import { createHash, randomBytes } from "node:crypto";
import type { AuthContext } from "../auth/auth-context.js";
import type { IdentityProvider, LoginAttempt } from "../clients/identity-provider.js";
import type { Logger } from "../observability/logger.js";
import type { SessionRepository } from "../repositories/session-repository.js";
import type { UserRepository } from "../repositories/user-repository.js";

export const SESSION_TTL_SECONDS = 12 * 3600; // une journée de travail, puis on se reconnecte

export type LoginResult = { ok: true; sessionToken: string } | { ok: false; reason: "not_invited" };

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

// 8.2b : relier une identité prouvée (Auth0) à une personne autorisée (nous), puis ouvrir et fermer sa session.
export class LoginService {
  constructor(
    private readonly identityProvider: IdentityProvider,
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly logger: Logger,
  ) {}

  start() {
    return this.identityProvider.start();
  }

  async finish(callbackQuery: string, attempt: LoginAttempt): Promise<LoginResult> {
    const identity = await this.identityProvider.finish(callbackQuery, attempt);
    const user = await this.users.findForLogin(identity);
    if (!user) {
      // Pas l'e-mail dans les logs : c'est une donnée personnelle. L'identifiant suffit pour retrouver la personne chez Auth0.
      this.logger.warn({ event: "auth.denied", subject: identity.subject, emailVerified: identity.emailVerified }, "connexion refusée : personne non invitée");
      return { ok: false, reason: "not_invited" };
    }
    const sessionToken = randomBytes(32).toString("base64url"); // 256 bits de hasard : impossible à deviner
    await this.sessions.create(hash(sessionToken), user.userId, SESSION_TTL_SECONDS);
    this.logger.info({ event: "auth.login", ...user }, "connexion");
    return { ok: true, sessionToken };
  }

  authenticate(sessionToken: string): Promise<AuthContext | null> {
    return this.sessions.findUser(hash(sessionToken));
  }

  // Ferme la session chez nous TOUT DE SUITE, puis donne l'adresse qui la ferme aussi chez Auth0.
  async logout(sessionToken: string | undefined): Promise<string> {
    if (sessionToken) await this.sessions.delete(hash(sessionToken));
    return this.identityProvider.logoutUrl();
  }
}