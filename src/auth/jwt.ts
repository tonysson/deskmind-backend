import { SignJWT, jwtVerify } from "jose";
import { UnauthorizedError } from "../errors.js";
import type { AuthContext, Role } from "./auth-context.js";

const ISSUER = "deskmind-dev";
const AUDIENCE = "deskmind-api";
const ALGORITHM = "HS256";

function keyFrom(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export interface TokenVerifier {
  verify(token: string): Promise<AuthContext>;
}

export class JwtTokenVerifier implements TokenVerifier {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    if (secret.length < 32) throw new Error("JWT_SECRET doit faire au moins 32 caractères");
    this.key = keyFrom(secret);
  }

  async verify(token: string): Promise<AuthContext> {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.key, { issuer: ISSUER, audience: AUDIENCE, algorithms: [ALGORITHM] }));
    } catch {
      throw new UnauthorizedError("Jeton invalide ou expiré");
    }

    const { sub, tenant_id, role } = payload;
    if (typeof sub !== "string" || typeof tenant_id !== "string" || (role !== "agent" && role !== "admin")) {
      throw new UnauthorizedError("Jeton incomplet");
    }
    return { userId: sub, tenantId: tenant_id, role };
  }
}

// Sert UNIQUEMENT en développement et en test. En production, c'est le fournisseur d'identité qui signe.
export async function signDevToken(
  secret: string,
  claims: { userId: string; tenantId: string; role: Role },
  expiresIn = "8h",
): Promise<string> {
  return new SignJWT({ tenant_id: claims.tenantId, role: claims.role })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(claims.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(keyFrom(secret));
}