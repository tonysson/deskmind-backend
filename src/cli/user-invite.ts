// 8.2b : autoriser une personne à entrer dans DeskMind.
// 8.5f : rangé dans src/ pour être compilé, et donc présent dans l'image de production.
// Usage : npm run user:invite -- alice@exemple.fr factura admin
import { z } from "zod";
import { ROLES } from "../auth/auth-context.js";
import { createPool, databaseUrlFromEnv } from "../db/pool.js";
import { PgUserRepository } from "../repositories/user-repository.js";

const [email, tenantId, role] = process.argv.slice(2);
const parsed = z.object({ email: z.email(), tenantId: z.string().min(1), role: z.enum(ROLES) }).safeParse({ email, tenantId, role });
if (!parsed.success) {
  console.error(`Usage : npm run user:invite -- <e-mail> <client> <${ROLES.join("|")}>`);
  process.exit(1);
}

// Les refus de PostgreSQL, traduits. C'est la BASE qui vérifie (8.3a, 8.3b).
const REFUSALS: Record<string, string> = {
  "23503": `Le client « ${parsed.data.tenantId} » n'existe pas.`, // clé étrangère
  "23514": "Le rôle « operator » va toujours avec le client « deskmind », et inversement.", // contrainte CHECK
};

const pool = createPool(databaseUrlFromEnv());
try {
  await new PgUserRepository(pool).invite(parsed.data);
  console.log(`${parsed.data.email} peut se connecter : client « ${parsed.data.tenantId} », rôle « ${parsed.data.role} ».`);
} catch (err) {
  const refusal = REFUSALS[(err as { code?: string }).code ?? ""];
  if (!refusal) throw err;
  console.error(`${refusal} Personne n'a été invité.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}