import * as oidc from "openid-client";
import type { ProvenIdentity } from "../repositories/user-repository.js";

// Ce qu'il faut retenir entre le départ vers Auth0 et le retour. Reste dans le navigateur (cookie), 10 minutes.
export interface LoginAttempt {
  state: string; // « ce retour répond bien à MON départ »
  nonce: string; // « ce jeton a été fabriqué pour CETTE connexion »
  codeVerifier: string; // PKCE : la moitié secrète du ticket
}

export interface IdentityProvider {
  start(): Promise<{ url: string; attempt: LoginAttempt }>;
  finish(callbackQuery: string, attempt: LoginAttempt): Promise<ProvenIdentity>;
  logoutUrl(): Promise<string>;
}

export interface OidcOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  callbackUrl: string; // doit être, au caractère près, dans « Allowed Callback URLs »
  afterLogoutUrl: string; // doit être dans « Allowed Logout URLs »
}

// 8.2b : tout le dialogue OpenID Connect. Aucun mot « Auth0 » dans le code : un autre fournisseur OIDC = d'autres réglages.
export class OidcIdentityProvider implements IdentityProvider {
  private config: Promise<oidc.Configuration> | undefined;

  constructor(private readonly options: OidcOptions) {}

  async start() {
    const config = await this.configuration();
    const attempt: LoginAttempt = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      codeVerifier: oidc.randomPKCECodeVerifier(),
    };
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: this.options.callbackUrl,
      scope: "openid email", // le strict nécessaire : qui c'est, et son e-mail
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.codeVerifier), // l'empreinte, jamais la moitié secrète
      code_challenge_method: "S256",
    });
    return { url: url.href, attempt };
  }

  // Échange le code contre les jetons, de serveur à serveur. La bibliothèque vérifie state, nonce, émetteur, destinataire et dates.
  async finish(callbackQuery: string, attempt: LoginAttempt): Promise<ProvenIdentity> {
    const tokens = await oidc.authorizationCodeGrant(await this.configuration(), new URL(`${this.options.callbackUrl}${callbackQuery}`), {
      expectedState: attempt.state,
      expectedNonce: attempt.nonce,
      pkceCodeVerifier: attempt.codeVerifier,
      idTokenExpected: true,
    });
    const claims = tokens.claims()!; // présent : idTokenExpected
    // On lit l'identité, puis on oublie les jetons : DeskMind n'appelle aucune API d'Auth0 au nom d'Alice.
    return {
      subject: claims.sub,
      email: typeof claims.email === "string" ? claims.email : null,
      emailVerified: claims.email_verified === true,
    };
  }

  async logoutUrl(): Promise<string> {
    const config = await this.configuration();
    if (!config.serverMetadata().end_session_endpoint) return this.options.afterLogoutUrl;
    return oidc.buildEndSessionUrl(config, { post_logout_redirect_uri: this.options.afterLogoutUrl }).href;
  }

  // La « carte de visite » du fournisseur, lue à la première connexion puis gardée.
  // Pas au démarrage : si Auth0 est en panne, l'API démarre quand même, et les personnes déjà connectées travaillent.
  private configuration(): Promise<oidc.Configuration> {
    this.config ??= oidc
      .discovery(new URL(this.options.issuer), this.options.clientId, this.options.clientSecret)
      .catch((error: unknown) => {
        this.config = undefined; // on réessaiera à la prochaine connexion
        throw error;
      });
    return this.config;
  }
}